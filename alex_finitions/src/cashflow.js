'use strict';

const {createHash}=require('node:crypto');
const {DatabaseSync}=require('node:sqlite');
const {parseBelfius}=require('./fixed-cost-import');
const {vatQuarter}=require('./dashboard');
const {todayISO,addDays,isValidISODate}=require('./format');
const multer=require('multer');

const hash=(value)=>createHash('sha256').update(value).digest('hex');
const MAX_ROWS=20000;
const euroLimit=99999999999;
const shortMonth=new Intl.DateTimeFormat('fr-BE',{month:'long',timeZone:'UTC'});

const views={mois:'Mois',trimestre:'Trimestre',annee:'Année'};
const titles={mois:'Solde du mois',trimestre:'Solde du trimestre',annee:'Solde de l’année'};
const validView=value=>typeof value==='string'&&Object.hasOwn(views,value);
const quarterOf=day=>vatQuarter(day).from;
function cashflowPeriod(today,view='mois',anchor=today) {
  if(!validView(view))view='mois';
  if(!isValidISODate(anchor)||anchor<'2000-01-01'||anchor>today)anchor=today;
  const year=Number(anchor.slice(0,4)),month=Number(anchor.slice(5,7))-1;
  const size={mois:1,trimestre:3,annee:12}[view];
  const start=Math.floor(month/size)*size;
  const first=new Date(Date.UTC(year,start,1));
  const from=first.toISOString().slice(0,10), to=new Date(Date.UTC(year,start+size,0)).toISOString().slice(0,10);
  return {view,from,to,today:to<today?to:today,title:titles[view],
    label:view==='annee'?String(year):view==='trimestre'?vatQuarter(from).label:shortMonth.format(first)+' '+year};
}
const chartRanges = [['1','1 mois'],['3','3 mois'],['6','6 mois'],['year','1 an']];
function cashflowHistoryPeriod(today,range='6') {
  const year=Number(today.slice(0,4)),month=Number(today.slice(5,7))-1;
  const start=range==='year'?0:month-({1:0,3:2,6:5}[range]??5);
  return {from:new Date(Date.UTC(year,start,1)).toISOString().slice(0,10),today};
}
function cookieView(req) {
  const match=/(?:^|;\s*)batibot_cash_view=(mois|trimestre|annee)(?:;|$)/.exec(req.get('cookie')||'');
  return match?.[1]||'mois';
}
const href=(view,from)=>'/solde?vue='+view+(from?'&periode='+from:'');

function bankLabel(value,max=100) {
  return String(value||'').replace(/\b[A-Z]{2}\s*\d{2}(?:[ -]*[A-Z0-9]){10,30}\b/gi,' ')
    .replace(/(?:\+{2,3}|\*{2,3})[\d\s/.-]+(?:\+{2,3}|\*{2,3})/g,' ')
    .replace(/\b(?:\d[ .-]?){8,}\b/g,' ')
    .replace(/[\x00-\x1f\x7f]+/g,' ').replace(/\s+/g,' ').trim().slice(0,max);
}
function reviewCashflowFiles(buffers,period) {
  let account=null;
  const rows=[];
  let outside=0, ignored=0;
  for(const file of buffers) for(const row of parseBelfius(file)) {
    const identity=hash('compte:'+row.account);
    if(account===null)account=identity;
    else if(account!==identity)throw new Error('Choisis des CSV d’un seul compte Belfius à la fois.');
    if(row.day<period.from||row.day>period.today){outside++;continue;}
    if(row.currency!=='EUR'||row.cents===0){ignored++;continue;}
    if(!Number.isSafeInteger(row.cents)||Math.abs(row.cents)>euroLimit)throw new Error('Un montant du CSV dépasse la limite acceptée.');
    rows.push({day:row.day,cents:row.cents,signature:hash(row.key),reference:row.sequence ? hash('reference:'+row.sequence) : null,
      invoiceReference:row.invoiceReference,salesReference:row.salesReference,countryHint:row.countryHint,
      payee:bankLabel(row.payee),label:bankLabel(row.label),memo:row.payee?'':bankLabel(row.memo).replace(/\d+/g,' ').replace(/\s+/g,' ').trim()});
  }
  if(!rows.length)throw new Error('Aucun mouvement en euros dans la période retenue. Vérifie les dates de l’export.');
  return {account,rows,outside,ignored};
}

function cashflowStore(file) {
  function withDb(fn) {
    const sql=new DatabaseSync(file);
    try {sql.exec('PRAGMA foreign_keys=ON;PRAGMA busy_timeout=5000');return fn(sql);}
    finally{sql.close();}
  }
  withDb(sql=>sql.exec(`
    CREATE TABLE IF NOT EXISTS cashflow_quarters (
      period TEXT PRIMARY KEY, account_hash TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS cashflow_movements (
      id INTEGER PRIMARY KEY,
      period TEXT NOT NULL REFERENCES cashflow_quarters(period) ON DELETE CASCADE,
      day TEXT NOT NULL, cents INTEGER NOT NULL,
      signature TEXT NOT NULL, reference_hash TEXT,
      UNIQUE(period,reference_hash)
    );
    CREATE INDEX IF NOT EXISTS cashflow_by_period_day ON cashflow_movements(period,day);
    CREATE INDEX IF NOT EXISTS cashflow_by_signature ON cashflow_movements(period,signature);
    CREATE TABLE IF NOT EXISTS cashflow_bank_state (
      singleton INTEGER PRIMARY KEY CHECK(singleton=1), revision INTEGER NOT NULL, applied_revision INTEGER NOT NULL
    );
    INSERT OR IGNORE INTO cashflow_bank_state VALUES (1, 0, 0);
  `));
  withDb(sql=>{
    const names=new Set(sql.prepare('PRAGMA table_info(cashflow_movements)').all().map(row=>row.name));
    for(const name of ['payee','label','memo','invoice_ref_hash','sales_ref_hash','country_hint'])if(!names.has(name))sql.exec(`ALTER TABLE cashflow_movements ADD COLUMN ${name} TEXT NOT NULL DEFAULT ''`);
    // Rows from 1.8.24 were already displayed; keep those as revision zero.
    if(!names.has('created_revision'))sql.exec('ALTER TABLE cashflow_movements ADD COLUMN created_revision INTEGER NOT NULL DEFAULT 0');
    sql.exec('CREATE INDEX IF NOT EXISTS cashflow_by_revision ON cashflow_movements(created_revision)');

  });
  return {
    add(period,batch) {
      return withDb(sql=>{
        sql.exec('BEGIN IMMEDIATE');
        try {
          const revision=sql.prepare('SELECT revision FROM cashflow_bank_state WHERE singleton=1').get().revision+1;
          const byAccount=sql.prepare('SELECT account_hash FROM cashflow_quarters WHERE period=?');
          const insertAccount=sql.prepare('INSERT INTO cashflow_quarters VALUES (?,?)');
          const count=sql.prepare('SELECT COUNT(*) AS n FROM cashflow_movements WHERE period=?');
          const sizes=new Map();
          for(const quarter of new Set(batch.rows.map(row=>quarterOf(row.day)))) {
            const existing=byAccount.get(quarter);
            if(existing&&existing.account_hash!==batch.account)throw new Error('Un trimestre de cette période contient des mouvements d’un autre compte. Aucun mouvement n’a été ajouté.');
            if(!existing)insertAccount.run(quarter,batch.account);
            sizes.set(quarter,count.get(quarter).n);
          }
          const byRef=sql.prepare('SELECT id,day,cents FROM cashflow_movements WHERE period=? AND reference_hash=?');
          const bySig=sql.prepare('SELECT id,reference_hash FROM cashflow_movements WHERE period=? AND signature=? ORDER BY id');
          const backfill=sql.prepare("UPDATE cashflow_movements SET invoice_ref_hash=? WHERE id=? AND invoice_ref_hash=''");
          const backfillSales=sql.prepare("UPDATE cashflow_movements SET sales_ref_hash=? WHERE id=? AND sales_ref_hash=''");
          const backfillCountry=sql.prepare("UPDATE cashflow_movements SET country_hint=? WHERE id=? AND country_hint=''");
          const saveHints=(row,id)=>{
            if(row.invoiceReference) backfill.run(row.invoiceReference,id);
            if(row.salesReference) backfillSales.run(row.salesReference,id);
            if(row.countryHint) backfillCountry.run(row.countryHint,id);
          };
          const markRef=sql.prepare('UPDATE cashflow_movements SET reference_hash=? WHERE id=?');
          const insert=sql.prepare('INSERT INTO cashflow_movements(period,day,cents,signature,reference_hash,payee,label,memo,created_revision,invoice_ref_hash,sales_ref_hash,country_hint) VALUES(?,?,?,?,?,?,?,?,?,?,?,?)');
          // Import numbered operations first. An overlapping export without numbers can then
          // match the same operation by fingerprint without hiding distinct numbered debits.
          let added=0,dupes=0;
          for(const row of [...batch.rows].sort((a,b)=>Number(Boolean(b.reference))-Number(Boolean(a.reference)))) {
            const quarter=quarterOf(row.day);
            if(row.reference) {
              const known=byRef.get(quarter,row.reference);
              if(known) {
                if(known.day!==row.day||known.cents!==row.cents)throw new Error('Une référence bancaire existe avec une autre date ou un autre montant. L’import complet a été annulé.');
                saveHints(row,known.id);dupes++;continue;
              }
            }
            const same=bySig.all(quarter,row.signature);
            if(!row.reference&&same.length){if(same.length===1) saveHints(row,same[0].id);dupes++;continue;}
            const unnumbered=same.find(it=>!it.reference_hash);
            if(row.reference&&unnumbered){markRef.run(row.reference,unnumbered.id);saveHints(row,unnumbered.id);dupes++;continue;}
            if(sizes.get(quarter)>=MAX_ROWS)throw new Error('Ce trimestre dépasse 20 000 mouvements. Aucun mouvement de cet import n’a été ajouté.');
            insert.run(quarter,row.day,row.cents,row.signature,row.reference,row.payee,row.label,row.memo,revision,row.invoiceReference||'',row.salesReference||'',row.countryHint||'');
            sizes.set(quarter,sizes.get(quarter)+1);
            added++;
          }
          if(added)sql.prepare('UPDATE cashflow_bank_state SET revision=? WHERE singleton=1').run(revision);
          sql.exec('COMMIT');
          return {added,dupes,outside:batch.outside,ignored:batch.ignored};
        }catch(e){sql.exec('ROLLBACK');throw e;}
      });
    },
    applyBalance() {
      return withDb(sql=>sql.prepare('UPDATE cashflow_bank_state SET applied_revision=revision WHERE singleton=1').run());
    },
    summary(period,detail=false,appliedOnly=false) {
      return withDb(sql=>{
        const {applied_revision,revision}=sql.prepare('SELECT revision,applied_revision FROM cashflow_bank_state WHERE singleton=1').get();
        const baseArgs=[quarterOf(period.from),quarterOf(period.today),period.from,period.today];
        const scans='period BETWEEN ? AND ? AND day BETWEEN ? AND ? AND created_revision <= ?';
        const args=[...baseArgs,appliedOnly?applied_revision:revision];
        const pending=sql.prepare('SELECT COUNT(*) AS n FROM cashflow_movements WHERE period BETWEEN ? AND ? AND day BETWEEN ? AND ? AND created_revision > ?')
          .get(...baseArgs,applied_revision).n;
        const anyPending=Boolean(pending||(revision>applied_revision
          &&sql.prepare('SELECT 1 FROM cashflow_movements WHERE created_revision>? LIMIT 1').get(applied_revision)));
        const mixed=sql.prepare(`SELECT COUNT(DISTINCT q.account_hash) AS n FROM cashflow_quarters q
          WHERE q.period IN(SELECT DISTINCT period FROM cashflow_movements WHERE ${scans})`).get(...args).n>1;
        const sums=sql.prepare(`SELECT substr(day,1,7) AS month,
          SUM(CASE WHEN cents>0 THEN cents ELSE 0 END) AS entries,
          SUM(CASE WHEN cents<0 THEN -cents ELSE 0 END) AS exits,
          COUNT(*) AS count, MIN(day) AS first, MAX(day) AS last
          FROM cashflow_movements WHERE ${scans} GROUP BY month ORDER BY month`).all(...args);
        const groups=new Map(sums.map(group=>[group.month,group]));
        const months=[];
        const date=new Date(period.from+'T00:00:00Z');
        const end=period.today.slice(0,7);
        while(date.toISOString().slice(0,7)<=end){
          const key=date.toISOString().slice(0,7);
          const group=groups.get(key);
          months.push({month:key,label:shortMonth.format(date),entries:group?.entries||0,exits:group?.exits||0,count:group?.count||0,
            last:group?.last||null,
            net:(group?.entries||0)-(group?.exits||0)});
          date.setUTCMonth(date.getUTCMonth()+1,1);
        }
        const total=months.reduce((acc,m)=>({entries:acc.entries+m.entries,exits:acc.exits+m.exits,count:acc.count+m.count}),{entries:0,exits:0,count:0});
        const movements=detail&&!mixed?sql.prepare('SELECT day,cents FROM cashflow_movements WHERE '+scans+' ORDER BY day DESC,id DESC LIMIT 200').all(...args):[];
        return {...total,mixed,pending,anyPending,net:mixed?null:total.entries-total.exits,from:sums[0]?.first,to:sums.at(-1)?.last,period,months,movements};
      });
    },
    bankOverview() {
      return withDb(sql=>sql.prepare(`SELECT COUNT(*) AS count,MIN(day) AS first,MAX(day) AS last,
        COALESCE(SUM(created_revision > (SELECT applied_revision FROM cashflow_bank_state WHERE singleton=1)),0) AS pending
        FROM cashflow_movements`).get());
    },
    bankRows(from,to) {
      return withDb(sql=>{
        const local=sql.prepare(`SELECT m.id,m.day,m.cents,m.signature,m.payee,m.label,m.memo,m.country_hint AS countryHint,q.account_hash
          FROM cashflow_movements m JOIN cashflow_quarters q ON q.period=m.period
          WHERE m.period BETWEEN ? AND ? AND m.day BETWEEN ? AND ? ORDER BY m.day DESC,m.id DESC LIMIT 60000`)
          .all(quarterOf(from),quarterOf(to),from,to);
        const counts=new Map();
        for(const row of local)counts.set(row.signature,(counts.get(row.signature)||0)+1);
        return local.map(({id,signature,account_hash,...row})=>({...row,account:account_hash,currency:'EUR',
          reviewKey:counts.get(signature)>1?hash('verification:'+id):signature}));
      });
    },
    remove(period) {
      return withDb(sql=>{
        if(typeof period==='string')return sql.prepare('DELETE FROM cashflow_quarters WHERE period=?').run(period);
        sql.exec('BEGIN IMMEDIATE');
        try {
          const removed=sql.prepare('DELETE FROM cashflow_movements WHERE period BETWEEN ? AND ? AND day BETWEEN ? AND ?')
            .run(quarterOf(period.from),quarterOf(period.to),period.from,period.to);
          sql.exec('DELETE FROM cashflow_quarters WHERE NOT EXISTS (SELECT 1 FROM cashflow_movements m WHERE m.period=cashflow_quarters.period)');
          sql.exec('COMMIT');
          return removed;
        }catch(e){sql.exec('ROLLBACK');throw e;}
      });
    },
  };
}

const csvUpload=multer({storage:multer.memoryStorage(),limits:{fileSize:1048576,files:5,fields:3,fieldSize:20,parts:9},
  fileFilter:(_req,file,cb)=>/\.csv$/i.test(file.originalname)?cb(null,true):cb(new Error('Seuls les CSV sont acceptés.')),
}).array('statements',5);

function installCashflowRoutes(app,{file,render,redirect,monthlyEstimate,bankReviewSummary,receiptCount=()=>0}) {
  const store=cashflowStore(file);
  function show(req,res,period,options={}) {
    const today=todayISO(), current=cashflowPeriod(today,period.view);
    const pivot=period.from===current.from?today:period.today;
    const prev=cashflowPeriod(today,period.view,addDays(period.from,-1)).from;
    const next=period.from<current.from?addDays(period.to,1):null;
    const links=Object.entries(views).map(([view,label])=>({view,label,url:href(view,cashflowPeriod(today,view,pivot).from)}));
    return render(req,res.status(options.status||200),'cashflow',{
      title:period.title,data:store.summary(period,true),links,
      previous:prev<period.from?href(period.view,prev):null,
      next:next?href(period.view,next):null,
      currentHref:period.from<current.from?href(period.view):null,
      vatPeriod:quarterOf(pivot),
      estimate:period.view==='mois'&&period.from===current.from?monthlyEstimate(today):null,
      saved:false,message:options.message||'',errors:options.errors||[],
    });
  }
  function showBank(req,res,options={}) {
    const bank=store.bankOverview();
    const review=bank.count?bankReviewSummary(todayISO()):{fixed:0,vat:0,vatItems:[]};
    return render(req,res.status(options.status||200),'bank-import',{
      title:'Banque',bank,review,receiptCount:receiptCount(),saved:false,message:options.message||'',errors:options.errors||[],
    });
  }
  function importResult(files,range) {
    const batch=reviewCashflowFiles(files.map(f=>f.buffer),range);
    const result=store.add(range,batch);
    const pieces=[result.added+' mouvement(s) ajouté(s)',result.dupes+' doublon(s) ignoré(s)'];
    if(result.outside)pieces.push(result.outside+' hors période');
    if(result.ignored)pieces.push(result.ignored+' hors EUR ou à zéro');
    return pieces.join(' · ');
  }
  app.get('/banque',(req,res)=>showBank(req,res));
  app.post('/banque/import',(req,res)=>{
    csvUpload(req,res,err=>{
      if(err||!req.files?.length)return showBank(req,res,{status:400,errors:['Choisis jusqu’à cinq exports CSV Belfius de 1 Mo maximum.']});
      try{
        return showBank(req,res,{message:importResult(req.files,{from:'2000-01-01',today:todayISO()})});
      }catch(error){return showBank(req,res,{status:400,errors:[error.message]});}
    });
  });
  app.get('/solde',(req,res)=>{
    const view=validView(req.query.vue)?req.query.vue:cookieView(req);
    if(validView(req.query.vue))res.cookie('batibot_cash_view',view,{maxAge:365*86400000,path:req.basePath||'/',sameSite:'lax',httpOnly:true,secure:req.secure});
    return show(req,res,cashflowPeriod(todayISO(),view,req.query.periode));
  });
  app.post('/solde/import',(req,res)=>{
    csvUpload(req,res,err=>{
      const period=cashflowPeriod(todayISO(),req.body?.view||cookieView(req),req.body?.period);
      if(err||!req.files?.length)return show(req,res,period,{status:400,errors:['Choisis jusqu’à cinq exports CSV Belfius de 1 Mo maximum.']});
      if(req.body.period!==period.from||!validView(req.body.view))return show(req,res,period,{status:400,errors:['Choisis la période qui correspond à l’export.']});
      try{
        const span=req.body.scope==='all'?{from:'2000-01-01',today:todayISO()}:period;
        return show(req,res,period,{message:importResult(req.files,span)});
      }catch(error){return show(req,res,period,{status:400,errors:[error.message]});}
    });
  });
  app.post('/solde/actualiser',(req,res)=>{
    const period=cashflowPeriod(todayISO(),req.body?.view,req.body?.period);
    if(req.body?.period!==period.from||!validView(req.body.view))return show(req,res,period,{status:400,errors:['Choisis une période valide avant de mettre à jour le solde.']});
    return redirect(req,res,href(period.view,period.from));
  });
  app.post('/solde/effacer',(req,res)=>{
    const period=cashflowPeriod(todayISO(),req.body?.view,req.body?.period);
    if(req.body?.period!==period.from||!validView(req.body.view)||req.body.confirm!=='1')return show(req,res,period,{status:400,errors:['Confirme la suppression des mouvements importés.']});
    try { store.remove(period); }
    catch (error) {
      if(!/FOREIGN KEY constraint failed/.test(error.message)) throw error;
      return show(req,res,period,{status:409,errors:['Cette période contient des entrées déjà traitées. Les mouvements et leurs liens ont été conservés.']});
    }
    return redirect(req,res,href(period.view,period.from));
  });
  return {home:(req,today)=>store.summary(cashflowPeriod(today,cookieView(req))),
    history:today=>{
      const ranges=chartRanges.map(([key,label])=>({key,label,...store.summary(cashflowHistoryPeriod(today,key))}));
      return {ranges};
    },bankRows:store.bankRows,bankOverview:store.bankOverview};
}
module.exports={cashflowHistoryPeriod,cashflowPeriod,reviewCashflowFiles,cashflowStore,installCashflowRoutes};
