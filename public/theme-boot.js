// The saved theme before the first paint, so a light window never flashes
// dark (from NovaCirrus's index.html; a file because the CSP allows no
// inline script). The first launch, or a theme saved as "system" by an
// older version, takes the system's appearance once and saves it.
// hooks/use-theme.ts owns the value after.
(function () {
  var t = null;
  try { t = localStorage.getItem("novapdf.theme"); } catch (e) {}
  if (t !== "light" && t !== "dark") {
    t = matchMedia("(prefers-color-scheme: light)").matches ? "light" : "dark";
    try { localStorage.setItem("novapdf.theme", t); } catch (e) {}
  }
  if (t === "light") document.documentElement.classList.add("light");
  // The custom theme picks' CSS (Settings > Appearance), so nobody sees the
  // default purple first. hooks/use-theme-picks.ts writes it.
  var css = "";
  try { css = localStorage.getItem("novapdf.themeCss") || ""; } catch (e) {}
  var style = document.createElement("style");
  style.id = "nova-theme";
  style.textContent = css;
  document.head.appendChild(style);
})();
