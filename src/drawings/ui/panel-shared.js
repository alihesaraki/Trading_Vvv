  export const el = (tag, cls = "", html = "") => {
    const e = document.createElement(tag);
    if (cls) e.className = cls;
    if (html) e.innerHTML = html;
    e.setAttribute("data-dr-ui", "");
    return e;
  };
  export const getPath = (d2, path) => path.split(".").reduce((o, k) => o == null ? o : o[k], d2);
  export function setPath(d2, path, v) {
    const ks = path.split(".");
    let o = d2;
    for (let i = 0; i < ks.length - 1; i++) o = o[ks[i]];
    o[ks[ks.length - 1]] = v;
  }
  export const esc2 = (s) => String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/"/g, "&quot;");
  export const hexOf = (c) => /^#[0-9a-f]{6}$/i.test(c) ? c : "#888888";
  /* last selected tab of the drawing settings window ("style" | "coords") */
  export let drTab = "style";
  export const setDrTab = (id) => { drTab = id; };
