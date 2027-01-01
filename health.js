/* Health log: feeling unwell? Symptoms, severity, temperature (°F), medicines and a note per day,
 * kept only in the person's own year file ("Health Log" sheet). Medicine reminders are the person's own
 * Firestore docs (reminders/…), pushed to the phone by the Apps Script and shown here with Taken / Skip.
 * Uses app.js globals (S, h, fill, icon, toast, sendQuick, fmt, todayKey, nowHM…). */
'use strict';

const Health = (() => {
  const SYMPTOMS = [['Fever', 'temperature'], ['Cold', 'droplet'], ['Cough', 'wind'], ['Sore throat', 'mood-sick'], ['Headache', 'brain'],
    ['Body pain', 'stretching'], ['Stomach upset', 'mood-nervous'], ['Acidity', 'flame'], ['Vomiting', 'mood-sick'], ['Loose motion', 'toilet-paper'],
    ['Period cramps', 'heartbeat'], ['Tiredness', 'zzz']];
  const SEV = [['mild', 'Mild'], ['moderate', 'Moderate'], ['bad', 'Bad']];
  const FEVER = 100.4;
  const H = { open: {}, remind: null, reminders: [], unsub: null, shown: new Set() };

  const rid = () => { const a = new Uint8Array(8); crypto.getRandomValues(a); return [...a].map(b => (b % 36).toString(36)).join('') + Date.now().toString(36).slice(-4); };
  const data = () => (S.data.health ||= { entries: [] });
  const ofDay = date => data().entries.filter(e => e.date === date).sort((a, b) => (a.time || '') < (b.time || '') ? -1 : 1);
  const t12 = hm => hm ? new Date(`2000-01-01T${hm}`).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' }) : '';
  const sevOf = date => ofDay(date).find(e => e.kind === 'Severity')?.value || '';
  const sick = date => ofDay(date).some(e => e.kind === 'Symptom' || e.kind === 'Medicine' || (e.kind === 'Temp' && e.value >= FEVER));

  function applyLocal(action, p) {
    const d = data();
    if (action === 'saveHealth') {
      const e = { id: p.id, date: p.date, time: p.time || '', kind: p.kind, value: p.kind === 'Temp' ? Number(p.value) : String(p.value), note: p.note || '' };
      const i = d.entries.findIndex(x => x.id === p.id);
      if (i >= 0) d.entries[i] = e; else d.entries.push(e);
    } else if (action === 'deleteHealth') {
      const ids = p.ids || [p.id];
      d.entries = d.entries.filter(x => !ids.includes(x.id));
    }
  }
  const save = (date, kind, value, extra = {}) => sendQuick('saveHealth', { id: extra.id || rid(), date, time: extra.time ?? nowHM(), kind, value, note: extra.note || '' });
  const del = ids => sendQuick('deleteHealth', { ids });

  /* ---------- Today ---------- */
  function build(date) {
    const wrap = h('div', { class: 'health-slot' });
    const paint = () => fill(wrap, ofDay(date).length || H.open[date] ? card(date, paint) : closed(date, paint));
    paint();
    return wrap;
  }
  function closed(date, paint) {
    if (S.readOnly) return h('span');
    return h('button', { class: 'btn ghost health-open', type: 'button', onclick: () => { H.open[date] = true; paint(); } },
      icon('first-aid-kit'), date === todayKey() ? ' Feeling unwell?' : ' Log how you felt');
  }
  function summaryLine(date) {
    const es = ofDay(date), temps = es.filter(e => e.kind === 'Temp').map(e => e.value), meds = es.filter(e => e.kind === 'Medicine');
    const parts = [];
    const sy = es.filter(e => e.kind === 'Symptom').map(e => e.value);
    if (sy.length) parts.push(sy.join(', '));
    if (temps.length) parts.push(`${Math.max(...temps)} °F max`);
    if (meds.length) {
      const c = {}; meds.forEach(m => { c[m.value] = (c[m.value] || 0) + 1; });
      parts.push(Object.entries(c).map(([k, n]) => n > 1 ? `${k} ×${n}` : k).join(', '));
    }
    return parts.join(' · ');
  }

  function card(date, paint) {
    const es = ofDay(date), ro = S.readOnly, sev = sevOf(date);
    const rerender = () => { paint(); S.countFns.forEach(f => f()); };
    // symptoms
    const on = new Map(es.filter(e => e.kind === 'Symptom').map(e => [norm(e.value), e]));
    const custom = es.filter(e => e.kind === 'Symptom' && !SYMPTOMS.some(([s]) => norm(s) === norm(e.value))).map(e => [e.value, 'point']);
    const chips = h('div', { class: 'chips health-chips' }, [...SYMPTOMS, ...custom].map(([s, ic]) => h('button', {
      class: 'chip', type: 'button', disabled: ro, 'aria-pressed': String(on.has(norm(s))),
      onclick: () => { const e = on.get(norm(s)); if (e) del([e.id]); else save(date, 'Symptom', s); rerender(); } }, icon(ic), ' ', s)),
      ro ? null : h('button', { class: 'chip', type: 'button', onclick: () => {
        const v = (prompt('Symptom') || '').trim().slice(0, 60);
        if (v && !on.has(norm(v))) { save(date, 'Symptom', v); rerender(); }
      } }, icon('plus'), ' Other'));
    // severity
    const sevRow = h('div', { class: 'seg health-sev', role: 'group', 'aria-label': 'How bad' }, SEV.map(([v, l]) => h('button', {
      type: 'button', disabled: ro, 'aria-pressed': String(sev === v), class: 'sev-' + v,
      onclick: () => {
        const id = 'sev' + date.replace(/-/g, '');
        if (sev === v) del([id]); else save(date, 'Severity', v, { id, time: '' });
        rerender();
      } }, l)));
    // temperature
    const temps = es.filter(e => e.kind === 'Temp');
    const tIn = h('input', { type: 'number', step: '0.1', min: '90', max: '110', inputmode: 'decimal', placeholder: 'e.g. 100.4', 'aria-label': 'Temperature in °F' });
    const tTime = h('input', { type: 'time', value: nowHM(), 'aria-label': 'Time' });
    const addTemp = () => {
      const v = Number(tIn.value);
      if (!(v >= 90 && v <= 110)) return toast('Temperature should be between 90 and 110 °F.', true);
      save(date, 'Temp', Math.round(v * 10) / 10, { time: tTime.value || nowHM() });
      if (v >= FEVER && !on.has('fever')) save(date, 'Symptom', 'Fever');
      rerender();
      if (v >= 103) toast('That is a high fever. Please see a doctor if it does not come down.', true);
    };
    tIn.addEventListener('keydown', e => { if (e.key === 'Enter') { e.preventDefault(); addTemp(); } });
    // medicines
    const meds = es.filter(e => e.kind === 'Medicine');
    const mIn = h('input', { type: 'text', maxlength: '60', placeholder: 'e.g. Dolo 650', 'aria-label': 'Medicine' });
    const mTime = h('input', { type: 'time', value: nowHM(), 'aria-label': 'Time taken' });
    const addMed = () => {
      const v = mIn.value.replace(/\s+/g, ' ').trim();
      if (!v) return toast('Type the medicine name.', true);
      save(date, 'Medicine', v, { time: mTime.value || nowHM() });
      H.remind = { med: v, every: 6, times: 3, from: mTime.value || nowHM(), date };
      rerender();
    };
    mIn.addEventListener('keydown', e => { if (e.key === 'Enter') { e.preventDefault(); addMed(); } });
    // note
    const noteE = es.find(e => e.kind === 'Note');
    const note = h('textarea', { rows: '2', maxlength: '500', placeholder: 'e.g. Saw the doctor, viral fever, rest 3 days', 'aria-label': 'Note', disabled: ro });
    note.value = noteE?.value || '';
    note.addEventListener('change', () => {
      const v = note.value.trim(), id = noteE?.id || 'note' + date.replace(/-/g, '');
      if (v) save(date, 'Note', v, { id, time: '' }); else if (noteE) del([noteE.id]);
      rerender();
    });
    const list = (items, fmtRow) => items.length ? h('ul', { class: 'health-list' }, items.map(e => h('li', null, fmtRow(e),
      ro ? null : h('button', { class: 'icon-btn', type: 'button', 'aria-label': 'Remove', onclick: () => { del([e.id]); rerender(); } }, icon('x'))))) : null;
    const sum = summaryLine(date);
    const upcoming = H.reminders.filter(r => !r.seenAt && r.deliverAt?.toMillis?.() > Date.now()).sort((a, b) => a.deliverAt.toMillis() - b.deliverAt.toMillis());
    return h('div', { class: 'section health-card' },
      h('div', { class: 'section-head' }, icon('first-aid-kit'), h('h2', null, 'Health'),
        h('span', { class: 'count' }, sum || 'How are you feeling?'),
        !es.length && !ro ? h('button', { class: 'icon-btn', type: 'button', 'aria-label': 'Close', onclick: () => { H.open[date] = false; paint(); } }, icon('x')) : null),
      h('div', { class: 'health-body' },
        h('div', { class: 'health-block' }, h('h3', null, 'Symptoms'), chips),
        h('div', { class: 'health-block' }, h('h3', null, 'How bad'), sevRow),
        h('div', { class: 'health-block' }, h('h3', null, 'Temperature'),
          list(temps, e => h('span', null, h('b', { class: e.value >= FEVER ? 'fever' : '' }, `${e.value} °F`), h('span', { class: 'muted' }, ` · ${t12(e.time)}`))),
          ro ? null : h('div', { class: 'health-add' }, tIn, tTime, h('button', { class: 'btn small', type: 'button', onclick: addTemp }, icon('plus'), ' Add'))),
        h('div', { class: 'health-block' }, h('h3', null, 'Medicines'),
          list(meds, e => h('span', null, h('b', null, e.value), h('span', { class: 'muted' }, ` · ${t12(e.time)}`))),
          ro ? null : h('div', { class: 'health-add' }, mIn, mTime, h('button', { class: 'btn small', type: 'button', onclick: addMed }, icon('plus'), ' Add')),
          H.remind && H.remind.date === date && !ro ? remindForm(rerender) : null,
          upcoming.length ? h('div', { class: 'health-upcoming' }, h('span', { class: 'muted' }, 'Reminders: '),
            upcoming.slice(0, 6).map(r => h('span', { class: 'health-rem' }, icon('bell'), ` ${r.med} · ${r.deliverAt.toDate().toLocaleString([], { weekday: 'short', hour: 'numeric', minute: '2-digit' })}`,
              h('button', { class: 'x', type: 'button', 'aria-label': 'Cancel reminder', onclick: async () => { await Account.cancelReminders([r.id]); toast('Reminder cancelled'); } }, icon('x'))))) : null),
        h('div', { class: 'health-block' }, h('h3', null, 'Note'), note),
        h('p', { class: 'sub health-privacy' }, icon('lock'), ' Only you can see this. It is not medical advice: see a doctor if you are worried.')));
  }

  /** after adding a medicine: optionally remind the next doses every N hours */
  function remindForm(rerender) {
    const r = H.remind;
    if (S.demo || typeof Account === 'undefined') return null;
    const every = h('select', { 'aria-label': 'Every' }, [4, 6, 8, 12, 24].map(n => h('option', { value: n }, `every ${n} h`)));
    every.value = r.every;
    const times = h('select', { 'aria-label': 'How many' }, [1, 2, 3, 4, 5, 6, 9, 12].map(n => h('option', { value: n }, plural(n, 'more dose'))));
    times.value = r.times;
    const when = () => {
      const [y, mo, d] = r.date.split('-').map(Number), [hh, mm] = r.from.split(':').map(Number), base = new Date(y, mo - 1, d, hh, mm).getTime();
      return Array.from({ length: Number(times.value) }, (_, i) => new Date(base + (i + 1) * Number(every.value) * 3600e3)).filter(x => x.getTime() > Date.now());
    };
    const hint = h('span', { class: 'muted' });
    const upd = () => { const w = when(); hint.textContent = w.length ? `Next: ${w[0].toLocaleString([], { weekday: 'short', hour: 'numeric', minute: '2-digit' })}` : ''; };
    every.onchange = times.onchange = upd; upd();
    return h('div', { class: 'health-remind' },
      h('span', null, icon('bell'), ` Remind me to take ${r.med} `), every, times, hint,
      h('span', { class: 'spacer' }),
      h('button', { class: 'btn small ghost', type: 'button', onclick: () => { H.remind = null; rerender(); } }, 'No thanks'),
      h('button', { class: 'btn small primary', type: 'button', onclick: async e => {
        const w = when();
        if (!w.length) return toast('Those times have passed.', true);
        e.currentTarget.disabled = true;
        try {
          await Account.addReminders(S.user.uid, S.user.email, r.med, w, 'g' + Date.now().toString(36));
          toast(`${plural(w.length, 'reminder')} set for ${r.med}. Turn on phone notifications in Settings to get them when the app is closed.`);
          H.remind = null; rerender();
        } catch (err) { toast(`${err.message} (publish the latest Firestore rules: README step 2)`, true); e.currentTarget.disabled = false; }
      } }, 'Remind me'));
  }

  /* ---------- reminders that are due: Taken / Skip ---------- */
  function watch() {
    if (H.unsub || !S.user || typeof Account?.watchReminders !== 'function') return;
    H.unsub = Account.watchReminders(S.user.uid, list => {
      H.reminders = list;
      due();
      clearTimeout(H.tick); H.tick = setTimeout(due, 60e3);
    });
  }
  function stop() { if (H.unsub) H.unsub(); H.unsub = null; H.reminders = []; }
  function due() {
    clearTimeout(H.tick); H.tick = setTimeout(due, 60e3);
    if (!S.data || S.readOnly || S.groupMode) return;
    const now = Date.now();
    const r = H.reminders.find(x => !x.seenAt && x.deliverAt?.toMillis?.() <= now && !H.shown.has(x.id));
    if (!r || document.querySelector('.health-due')) return;
    H.shown.add(r.id);
    const close = () => ov.remove();
    const ov = h('div', { class: 'modal-overlay health-due' },
      h('div', { class: 'card notice-modal' },
        h('div', { class: 'notice-ico' }, icon('pill')),
        h('h2', null, `Time for ${r.med}`),
        h('p', { class: 'sub' }, `Due at ${r.deliverAt.toDate().toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}.`),
        h('div', { class: 'row-actions' },
          h('button', { class: 'btn ghost', type: 'button', onclick: () => { Account.markReminder(r.id, false); close(); toast('Skipped'); due(); } }, 'Skip'),
          h('span', { class: 'spacer' }),
          h('button', { class: 'btn primary', type: 'button', onclick: () => {
            const t = todayKey();
            if (t >= S.idx.first && t <= S.idx.last) save(t, 'Medicine', r.med, { time: nowHM() });
            Account.markReminder(r.id, true); close(); toast(`${r.med} logged`);
            if (S.tab === 'log') renderTab();
            due();
          } }, icon('check'), ' Taken'))));
    document.body.append(ov);
  }

  /* ---------- Insights → Health ---------- */
  function spells(from, to) {
    const days = [...new Set(data().entries.filter(e => e.date >= from && e.date <= to).map(e => e.date))].filter(sick).sort();
    const out = [];
    for (const d of days) {
      const last = out[out.length - 1];
      if (last && addDays(last.to, 2) >= d) { last.to = d; last.days.push(d); } else out.push({ from: d, to: d, days: [d] });
    }
    for (const s of out) {
      const es = data().entries.filter(e => e.date >= s.from && e.date <= s.to);
      const c = {}; es.filter(e => e.kind === 'Symptom').forEach(e => { c[e.value] = (c[e.value] || 0) + 1; });
      s.symptoms = Object.entries(c).sort((a, b) => b[1] - a[1]).map(x => x[0]);
      const temps = es.filter(e => e.kind === 'Temp').map(e => e.value);
      s.maxTemp = temps.length ? Math.max(...temps) : null;
      s.meds = [...new Set(es.filter(e => e.kind === 'Medicine').map(e => e.value))];
      s.note = es.filter(e => e.kind === 'Note').map(e => e.value).join(' · ');
      s.length = s.days.length;
    }
    return out;
  }
  function view([a, b], body) {
    const sp = spells(a, b), sickDays = sp.reduce((t, s) => t + s.length, 0);
    const c = {}; data().entries.filter(e => e.kind === 'Symptom' && e.date >= a && e.date <= b).forEach(e => { c[e.value] = (c[e.value] || 0) + 1; });
    const top = Object.entries(c).sort((x, y) => y[1] - x[1]);
    const maxT = Math.max(0, ...data().entries.filter(e => e.kind === 'Temp' && e.date >= a && e.date <= b).map(e => e.value));
    body.append(h('div', { class: 'grid-tiles' },
      tile('Sick days', String(sickDays), sp.length ? `${plural(sp.length, 'time')} unwell` : 'None logged'),
      tile('Longest spell', sp.length ? plural(Math.max(...sp.map(s => s.length)), 'day') : '—'),
      tile('Highest temperature', maxT ? `${maxT} °F` : '—', maxT >= FEVER ? 'fever' : ''),
      tile('Most common', top[0]?.[0] || '—', top[0] ? plural(top[0][1], 'day') : '')));
    if (!sp.length) { body.append(h('div', { class: 'card', style: 'margin-top:16px' }, h('p', { class: 'muted' }, 'No sick days in this period. Use "Feeling unwell?" on Today when you are.'))); return; }
    // sick days per month
    const months = {}; sp.forEach(s => s.days.forEach(d => { const m = monthOf(d); months[m] = (months[m] || 0) + 1; }));
    const ms = [...new Set(rangeDays(a, b).map(monthOf))];
    const cv = h('canvas');
    body.append(h('div', { class: 'card', style: 'margin-top:16px' }, h('h2', null, 'Sick days by month'), h('div', { class: 'chart-box' }, cv)));
    setTimeout(() => chart(cv, { type: 'bar', data: { labels: ms.map(m => monthLabel(m).slice(0, 3)), datasets: [{ label: 'Sick days', data: ms.map(m => months[m] || 0), backgroundColor: css('--bad') || '#e0625a', borderRadius: 4, maxBarThickness: 30 }] },
      options: { plugins: { legend: { display: false } }, scales: { y: { beginAtZero: true, ticks: { stepSize: 1 } }, x: { grid: { display: false } } } } }), 0);
    // history
    body.append(h('div', { class: 'card', style: 'margin-top:16px' }, h('h2', null, 'Illness history'),
      h('ul', { class: 'health-history' }, [...sp].reverse().map(s => h('li', null,
        h('div', { class: 'hh-head' }, h('b', null, s.from === s.to ? fmt(s.from) : `${fmt(s.from)} – ${fmt(s.to)}`), h('span', { class: 'pill' }, plural(s.length, 'day')),
          s.maxTemp ? h('span', { class: 'pill' + (s.maxTemp >= FEVER ? ' warn' : '') }, `${s.maxTemp} °F`) : null),
        s.symptoms.length ? h('div', null, s.symptoms.join(', ')) : null,
        s.meds.length ? h('div', { class: 'muted' }, icon('pill'), ' ', s.meds.join(', ')) : null,
        s.note ? h('div', { class: 'muted' }, s.note) : null))),
      top.length ? insightList([['📋', `Most logged: ${top.slice(0, 3).map(([k, n]) => `${k} (${plural(n, 'day')})`).join(', ')}.`]]) : null));
  }

  /** for the Assistant */
  function summary(a, b) {
    const sp = spells(a, b);
    const es = data().entries.filter(e => e.date >= a && e.date <= b);
    return {
      sick_days: sp.reduce((t, s) => t + s.length, 0),
      spells: sp.map(s => ({ from: s.from, to: s.to, days: s.length, symptoms: s.symptoms, max_temp_f: s.maxTemp, medicines: s.meds, note: s.note || undefined })),
      entries: es.slice(-60).map(e => ({ date: e.date, time: e.time || undefined, kind: e.kind, value: e.value })),
      note: 'Logged by the person; temperatures in °F. Not a diagnosis.'
    };
  }

  return { build, applyLocal, watch, stop, due, view, summary, sick, spells };
})();
