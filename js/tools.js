// Weather, battery, timers and time helpers.
import { settings } from './settings.js';

const WMO = {
  0: 'clear sky', 1: 'mainly clear', 2: 'partly cloudy', 3: 'overcast', 45: 'fog', 48: 'freezing fog',
  51: 'light drizzle', 53: 'drizzle', 55: 'heavy drizzle', 61: 'light rain', 63: 'rain', 65: 'heavy rain',
  66: 'freezing rain', 67: 'heavy freezing rain', 71: 'light snow', 73: 'snow', 75: 'heavy snow', 80: 'rain showers',
  81: 'heavy showers', 82: 'violent showers', 95: 'thunderstorm', 96: 'thunderstorm with hail', 99: 'severe thunderstorm',
};

let weatherCache = null;

export async function weather(place = null) {
  const s = settings.get();
  let lat = s.lat, lon = s.lon, name = s.city;
  if (place) {
    const g = await fetch(`https://geocoding-api.open-meteo.com/v1/search?name=${encodeURIComponent(place)}&count=1`, { signal: AbortSignal.timeout(4000) }).then((r) => r.json());
    const hit = g?.results?.[0];
    if (!hit) throw new Error(`I couldn't find a place called ${place}.`);
    lat = hit.latitude; lon = hit.longitude; name = hit.name;
  } else if (weatherCache && Date.now() - weatherCache.ts < 15 * 60e3) return weatherCache;
  const url = `https://api.open-meteo.com/v1/forecast?latitude=${lat}&longitude=${lon}&current=temperature_2m,apparent_temperature,relative_humidity_2m,weather_code,wind_speed_10m&daily=temperature_2m_max,temperature_2m_min,precipitation_probability_max,weather_code&timezone=auto&forecast_days=2`;
  const j = await fetch(url, { signal: AbortSignal.timeout(5000) }).then((r) => r.json());
  const c = j.current, d = j.daily;
  const out = {
    ts: Date.now(), place: name,
    temp: Math.round(c.temperature_2m), feels: Math.round(c.apparent_temperature), humidity: c.relative_humidity_2m,
    wind: Math.round(c.wind_speed_10m), text: WMO[c.weather_code] || 'unknown conditions',
    today: { max: Math.round(d.temperature_2m_max[0]), min: Math.round(d.temperature_2m_min[0]), rain: d.precipitation_probability_max[0] },
    tomorrow: { max: Math.round(d.temperature_2m_max[1]), min: Math.round(d.temperature_2m_min[1]), rain: d.precipitation_probability_max[1], text: WMO[d.weather_code[1]] || '' },
  };
  if (!place) weatherCache = out;
  return out;
}

export function weatherSentence(w, day = 'today') {
  if (day === 'tomorrow') return `Tomorrow in ${w.place}: ${w.tomorrow.text}, ${w.tomorrow.min} to ${w.tomorrow.max} degrees, ${w.tomorrow.rain}% chance of rain.`;
  return `${w.place} is ${w.temp} degrees with ${w.text}, feels like ${w.feels}. Today ${w.today.min} to ${w.today.max}, ${w.today.rain}% chance of rain.`;
}

export async function battery(onChange) {
  if (!navigator.getBattery) return null;
  const b = await navigator.getBattery();
  const emit = () => onChange?.({ level: b.level, charging: b.charging });
  b.addEventListener('levelchange', emit);
  b.addEventListener('chargingchange', emit);
  emit();
  return b;
}

const timers = new Map();
let timerSeq = 0;
export function startTimer(ms, onDone) {
  const id = ++timerSeq;
  const end = Date.now() + ms;
  const t = setTimeout(() => { timers.delete(id); onDone(id); }, ms);
  timers.set(id, { id, end, t });
  return { id, end };
}
export const activeTimers = () => [...timers.values()].map(({ id, end }) => ({ id, end }));
export function cancelTimers() { for (const t of timers.values()) clearTimeout(t.t); timers.clear(); }

export function spokenDuration(ms) {
  const s = Math.round(ms / 1000), h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), sec = s % 60;
  return [h && `${h} hour${h > 1 ? 's' : ''}`, m && `${m} minute${m > 1 ? 's' : ''}`, sec && !h && `${sec} second${sec > 1 ? 's' : ''}`].filter(Boolean).join(' ') || '0 seconds';
}
export const timeStr = (t = Date.now()) => new Date(t).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
export const dateStr = (t = Date.now()) => new Date(t).toLocaleDateString([], { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' });
export function partOfDay() {
  const h = new Date().getHours();
  return h < 5 ? 'evening' : h < 12 ? 'morning' : h < 17 ? 'afternoon' : 'evening';
}
