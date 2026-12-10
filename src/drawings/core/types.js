  // types: DEFAULT_STYLE, the base look every new drawing starts from (tools override parts of it)
  /* Tools override only the keys they need; the rest comes from here. Colours are hex, fillOpacity is 0..1. */
  /* Keep the shared style complete so each tool can override only meaningful differences. */
  export const DEFAULT_STYLE = {
    color: "#2962ff",
    width: 2,
    dash: "solid",
    fill: "#2962ff",
    fillOpacity: 0.15,
    textColor: "#d1d4dc",
    fontSize: 12,
    extL: false,
    extR: false
  };
