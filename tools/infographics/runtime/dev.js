/* Режим разработки: render.py --html пишет страницу с window.KS_SPEC и этим скриптом —
   появляется ползунок времени и кнопка ▶. Рендер этот файл не использует. */
(async () => {
  if (!window.KS_SPEC) return;
  document.body.classList.add("dev");
  const { duration } = await KS.load(window.KS_SPEC);
  const bar = document.createElement("div");
  bar.style.cssText = "position:fixed;left:0;right:0;bottom:0;padding:12px 20px;background:#000c;color:#ddd;font:14px monospace;display:flex;gap:16px;align-items:center;z-index:9";
  bar.innerHTML = `<button id=pl>▶</button><input id=sl type=range min=0 max=${duration} step=0.001 value=${duration} style="flex:1"><span id=tm></span>`;
  document.body.append(bar);
  const sl = bar.querySelector("#sl"), tm = bar.querySelector("#tm"), pl = bar.querySelector("#pl");
  const show = t => { KS.seek(t); tm.textContent = t.toFixed(2) + " / " + duration.toFixed(2) + " c"; };
  sl.oninput = () => show(+sl.value);
  let t0 = null;
  pl.onclick = () => { t0 = performance.now(); const tick = n => { const t = (n - t0) / 1000; sl.value = t; show(Math.min(t, duration)); if (t < duration) requestAnimationFrame(tick); }; requestAnimationFrame(tick); };
  show(duration);
})();
