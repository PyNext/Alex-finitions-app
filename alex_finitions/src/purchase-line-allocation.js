'use strict';

const {toUnits,display,partCents}=require('../public/purchase-quantity');

// Older allocations reserved an entire line. Keep the original digest and treat
// those lines as fully used. A changed document must be reviewed before splitting.
function remainingLines(picker, allocations) {
  if (!picker || allocations.some(a=>!a.line_ids || a.line_digest!==picker.digest)) return null;
  const lines=picker.lines.map(l=>({...l,units:toUnits(l.quantity),remainingUnits:toUnits(l.quantity),remainingCents:l.amount,used:false}));
  for (const allocated of allocations) {
    const ids=JSON.parse(allocated.line_ids);
    const quantities=allocated.line_quantities ? new Map(JSON.parse(allocated.line_quantities).map(([id,...values])=>[id,values])) : null;
    for (const id of ids) {
      const row=lines[id];
      if (!row || row.used) return null;
      const counted=quantities?.get(id);
      if (counted) {
        const [units,cents]=counted;
        if(!row.units || !Number.isSafeInteger(units) || units<=0 || units>row.remainingUnits
          || !Number.isSafeInteger(cents) || cents<0 || cents>row.remainingCents) return null;
        row.remainingUnits-=units;
        row.remainingCents-=cents;
        row.used=row.remainingUnits===0;
      } else {
        row.used=true;
        row.remainingUnits=0;
        row.remainingCents=0;
      }
    }
  }
  return lines;
}
function allocateLines(picker, allocations, quantities) {
  const available=remainingLines(picker,allocations);
  if(!available) return null;
  const saved=[];
  let amount=0;
  for(const [id,units] of quantities) {
    const row=available[id];
    if(!row || row.used || (row.units && (!Number.isSafeInteger(units) || units<1 || units>row.remainingUnits))
      || (!row.units && units!==null)) return null;
    const part=partCents(row.amount,row.units,units,row.remainingUnits,row.remainingCents);
    amount+=part;
    if(row.units) saved.push([id,units,part]);
  }
  return {amount,lineIds:JSON.stringify(quantities.map(([id])=>id)),lineQuantities:JSON.stringify(saved),digest:picker.digest};
}
module.exports={remainingLines,allocateLines,toUnits,display,partCents};
