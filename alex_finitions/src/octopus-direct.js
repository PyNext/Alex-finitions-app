'use strict';

const REST = 'https://service.inaras.be/octopus-rest-api/v1';
const SYNC = 'https://service.inaras.be/octopus-filesync-api/v1';
const { MAX_BYTES, readInvoice, safeDate } = require('./octopus-ubl');
const DAY = 24 * 60 * 60 * 1000;

async function request(fetchImpl, url, options = {}) {
  const { headers, ...rest } = options;
  return fetchImpl(url, {
    redirect: 'error', signal: AbortSignal.timeout(7000), ...rest,
    headers: { Accept: 'application/json', ...headers },
  });
}

async function listOctopus({ fetchImpl, clientId, user, password, since, expectedDossier, connectOnly=false }) {
  const auth = await request(fetchImpl, REST + '/authentication', {
    method: 'POST',
    headers: { softwareHouseUuid: clientId, 'Content-Type': 'application/json' },
    body: JSON.stringify({ user, password }),
  });
  if ([401, 403].includes(auth.status)) return { status: 'direct-rejected' };
  if (!auth.ok) return { status: 'direct-unavailable' };
  const { token } = await auth.json();
  if (typeof token !== 'string' || !token) return { status: 'direct-unavailable' };
  const dossierResponse = await request(fetchImpl, REST + '/dossiers', { headers: { Token: token } });
  if (!dossierResponse.ok) return { status: 'direct-dossiers-denied' };
  const dossiers = await dossierResponse.json();
  if (!Array.isArray(dossiers)) return { status: 'direct-unavailable' };
  const dossierCount = dossiers.length;
  if (dossierCount !== 1) return { status: 'direct-no-selection', dossierCount };

  const dossier = dossiers[0]?.dossierKey?.id;
  if (!Number.isSafeInteger(dossier) || dossier <= 0) return { status: 'direct-unavailable' };
  if (expectedDossier && expectedDossier !== dossier) return { status: 'direct-dossier-mismatch' };
  const dossierQuery = new URLSearchParams({ dossierId: String(dossier) });
  // This POST only gets a temporary access token; it does not change the accounting dossier.
  const connection = await request(fetchImpl, SYNC + '/authentication/connect?' + dossierQuery, {
    method: 'POST', headers: { Token: token },
  });
  if (!connection.ok) return { status: 'direct-peppol-denied' };
  const authResult = await connection.json();
  const dossierToken = authResult.Dossiertoken ?? authResult.dossierToken;
  if (typeof dossierToken !== 'string' || !dossierToken) return { status: 'direct-peppol-denied' };
  if (connectOnly) return { status:'direct-verified', dossier,dossierToken };
  const recent = new URLSearchParams({ modifiedTimeStamp: since + ' 00:00:00' });
  const peppol = await request(fetchImpl, SYNC + '/dossiers/' + dossier + '/peppolfiles?' + recent, {
    headers: { dossierToken },
  });
  if (!peppol.ok) return { status: 'direct-peppol-denied' };
  const files = await peppol.json();
  if (!Array.isArray(files)) return { status: 'direct-peppol-denied' };
  const eligible = new Map();
  for (const { fileName, fileDate } of files.filter(v => v && typeof v === 'object')) {
    if (typeof fileName !== 'string' || fileName.length > 255 || !/^[^\/\\\u0000-\u001f\u007f]+$/u.test(fileName) || !safeDate(fileDate)) continue;
    eligible.set(fileDate + ':' + fileName, { fileName, fileDate });
  }
  return { status: 'direct-verified', fileCount: files.length, since, dossier, dossierToken, candidates: [...eligible.values()] };
}

async function listImportFiles({fetchImpl=globalThis.fetch,since,...credentials}) {
  if(!safeDate(since)) return null;
  try {
    const session=await listOctopus({fetchImpl,...credentials,connectOnly:true});
    if(session.status!=='direct-verified')return null;
    const params=new URLSearchParams({modifiedTimeStamp:since+' 00:00:00'});
    const response=await request(fetchImpl,SYNC+'/dossiers/'+session.dossier+'/importfiles?'+params,{
      headers:{dossierToken:session.dossierToken},
    });
    if(!response.ok){await response.body?.cancel();return null;}
    const files=await response.json();
    if(!Array.isArray(files))return null;
    const names=[...new Set(files.map(x=>x?.fileName).filter(name=>typeof name==='string'&&name.length<=255&&safeImportName(name)))];
    return {names:names.sort((a,b)=>a.localeCompare(b,'fr')),partial:files.some(x=>typeof x?.fileName!=='string'||x.fileName.length>255||!safeImportName(x.fileName))};
  } catch{return null;}
}

function safeImportName(name) {
  return name.trim() && !/[\x00-\x1f\x7f/\\]/.test(name) && name!=='.' && name!=='..';
}

async function probeOctopus({ now, offerPreview = () => {}, ...params }) {
  const since = new Date(now() - 30 * DAY).toISOString().slice(0, 10);
  const listed = await listOctopus({ ...params, since });
  if (listed.status !== 'direct-verified') return listed;
  const { dossier, dossierToken, candidates, fileCount } = listed;
  if (candidates.length) {
    offerPreview({ dossier, dossierToken, candidates: candidates.sort((a, b) => b.fileDate.localeCompare(a.fileDate)).slice(0, 50) });
  }
  return { status: 'direct-verified', fileCount, since };
}

async function downloadOctopus({ fetchImpl, dossier, dossierToken, file, purchaseMode = false }) {
  // Octopus documents this POST as retrieval only. It returns one file as binary.
  const response = await request(fetchImpl, SYNC + '/dossiers/' + dossier + '/peppolfiles', {
    method: 'POST',
    headers: { Accept: 'application/octet-stream', 'Content-Type': 'application/json', dossierToken },
    body: JSON.stringify({ fileDate: file.fileDate, fileName: file.fileName }),
  });
  if (!response.ok || !response.body) {
    await response.body?.cancel();
    if (purchaseMode && [401,403,429].includes(response.status)) return { status: 'preview-paused' };
    return { status: 'preview-unavailable' };
  }
  if (Number(response.headers.get('content-length')) > MAX_BYTES) {
    await response.body.cancel();
    return { status: 'preview-too-large' };
  }
  const reader = response.body.getReader();
  const chunks = [];
  let size = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > MAX_BYTES) {
        await reader.cancel();
        return { status: 'preview-too-large' };
      }
      chunks.push(value);
    }
  } finally { reader.releaseLock(); }
  return { status:'preview-ready', bytes:Buffer.concat(chunks,size) };
}
async function previewOctopus(params) {
  const fetched=await downloadOctopus(params);
  if (!fetched.bytes) return fetched;
  const invoice=readInvoice(fetched.bytes,{purchaseMode:params.purchaseMode});
  return invoice ? { status:'preview-ready',invoice } : { status:'preview-format' };
}
module.exports = { listOctopus, listImportFiles, probeOctopus, previewOctopus, downloadOctopus };
