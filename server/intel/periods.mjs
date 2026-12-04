function dayOffset(date, offset) {
  return new Date(date.getFullYear(), date.getMonth(), date.getDate() + offset);
}

function range(from, to, label) {
  return { from: from.toISOString(), to: to.toISOString(), label };
}

export function resolveComparePeriods(question, now = new Date()) {
  const q = String(question).normalize('NFD').replace(/\p{M}/gu, '').toLowerCase();
  const end = dayOffset(now, 1);
  let start, previousStart, previousEnd, currentLabel, previousLabel;
  const days = (/ultima semana/.test(q) ? ['', '7'] : null) || q.match(/\b(?:ultimos?\s+)?(\d+)\s+dias?\b/);
  if (/antes.+depois/.test(q)) {
    const date=q.match(/\b(\d{4})-(\d{2})-(\d{2})\b/) || q.match(/\b(\d{2})\/(\d{2})\/(\d{4})\b/);
    if(!date)return null;
    const [year,month,day]=date[1].length===4 ? date.slice(1).map(Number) : [date[3],date[2],date[1]].map(Number);
    const anchor=new Date(year,month-1,day);
    const n=days?Number(days[1]):7;
    if(anchor.getMonth()!==month-1 || anchor.getDate()!==day || n<1 || n>3660 || anchor>=end)return null;
    const after=new Date(Math.min(+end,+dayOffset(anchor,n)));
    const count=Math.round((after-anchor)/86400000);
    return {label:'Comparação em torno de '+date[0],current:range(anchor,after,count+' dias a partir de '+date[0]),previous:range(dayOffset(anchor,-count),anchor,count+' dias anteriores à data informada')};
  }
  if (/\bhoje\b/.test(q)) { // "hoje" sozinho também compara com ontem
    start = dayOffset(now, 0);
    previousStart = dayOffset(now, -1);
    currentLabel = 'hoje'; previousLabel = 'ontem';
  } else if (/\b(?:n?est[ea]|ess[ea]|n?ess[ea]) semana\b/.test(q)) {
    start = dayOffset(now, -((now.getDay() + 6) % 7));
    previousStart = dayOffset(start, -7);
    previousEnd = dayOffset(end, -7);
    currentLabel = 'semana até hoje'; previousLabel = 'mesmos dias da semana anterior';
  } else if (/\b(?:n?este|n?esse) mes\b|\bmes (?:atual|corrente)\b/.test(q)) {
    start = new Date(now.getFullYear(), now.getMonth(), 1);
    previousStart = new Date(now.getFullYear(), now.getMonth()-1, 1);
    previousEnd = new Date(Math.min(+start, +dayOffset(previousStart, now.getDate())));
    currentLabel = 'mês até hoje'; previousLabel = 'mesmos dias disponíveis do mês anterior';
  } else if (days && /ultim|compar|anterio|versus|\bvs\b|contra/.test(q)) {
    const n = Number(days[1]);
    if (n < 1 || n > 3660) return null;
    start = dayOffset(end, -n);
    previousStart = dayOffset(start, -n);
    currentLabel = `últimos ${n} dias`; previousLabel = `${n} dias anteriores`;
  } else return null;
  return { label: currentLabel + ' vs ' + previousLabel, current: range(start,end,currentLabel), previous: range(previousStart,previousEnd || start,previousLabel) };
}

export function pctChange(curr, prev) {
  if (!prev) return { pct: curr ? null : 0, note: curr ? 'sem base no período anterior' : 'ambos zero' };
  return { pct: Math.round((curr-prev)/prev*1000)/10, note: null };
}
