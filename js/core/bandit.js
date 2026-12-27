// Learns which provider/key answers fastest and most reliably, rotates keys, and rests rate-limited ones.
export class ProviderBandit {
  constructor(state = {}) { this.s = state; }

  stat(id) { return (this.s[id] ||= { n: 0, ok: 0, lat: 900, cool: 0 }); }

  // Lower is better: expected first-token latency, penalised by failure rate, with an exploration bonus.
  score(id, total, now = Date.now()) {
    const st = this.stat(id);
    if (st.cool > now) return Infinity;
    const success = (st.ok + 1) / (st.n + 2);
    const explore = 250 * Math.sqrt(Math.log(total + 2) / (st.n + 1));
    return st.lat / success - explore;
  }

  rank(ids, now = Date.now()) {
    const total = ids.reduce((s, id) => s + this.stat(id).n, 0);
    return ids.map((id) => ({ id, sc: this.score(id, total, now) })).filter((x) => x.sc < Infinity).sort((a, b) => a.sc - b.sc).map((x) => x.id);
  }

  success(id, firstTokenMs) {
    const st = this.stat(id);
    st.n++; st.ok++;
    st.lat = st.n === 1 ? firstTokenMs : 0.7 * st.lat + 0.3 * firstTokenMs;
  }

  failure(id, { status, retryAfter } = {}, now = Date.now()) {
    const st = this.stat(id);
    st.n++;
    if (status === 429 || status === 402) st.cool = now + Math.min(3600, Math.max(20, Number(retryAfter) || 60)) * 1000;
    else if (status === 401 || status === 403) st.cool = now + 6 * 3600e3;
    else st.lat = Math.min(8000, st.lat * 1.3);
  }

  // Task-specific learning (coding, maths, teaching…): uses the task's own numbers once it has 3+ samples,
  // otherwise the arm's overall numbers. Rate-limit cooldowns are always global, because quotas are per key.
  rankFor(task, ids, now = Date.now()) {
    const pick = (id) => { const t = this.s[`${task}|${id}`]; return t && t.n >= 3 ? t : this.stat(id); };
    const total = ids.reduce((s, id) => s + pick(id).n, 0);
    return ids.map((id) => {
      const st = pick(id), g = this.stat(id);
      if (g.cool > now) return { id, sc: Infinity };
      const success = (st.ok + 1) / (st.n + 2);
      return { id, sc: st.lat / success - 250 * Math.sqrt(Math.log(total + 2) / (st.n + 1)) };
    }).filter((x) => x.sc < Infinity).sort((a, b) => a.sc - b.sc).map((x) => x.id);
  }
  successFor(task, id, ms) { this.success(id, ms); if (task) this.success(`${task}|${id}`, ms); }
  failureFor(task, id, err, now = Date.now()) { this.failure(id, err, now); if (task) { const st = this.stat(`${task}|${id}`); st.n++; } }
  // Racing two routes costs a second request; only worth it while the best route is unproven or slow.
  shouldRace(id) { const st = this.stat(id); return !(st.n >= 5 && (st.ok + 1) / (st.n + 2) > 0.85 && st.lat < 900); }

  toJSON() { return this.s; }
}
