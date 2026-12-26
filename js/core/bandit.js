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

  toJSON() { return this.s; }
}
