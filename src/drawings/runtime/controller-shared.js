  export const HIT_TOL = 6;
  export const HANDLE_R = 8;
  export const HANDLE_TOUCH_R = 30;
  export const COARSE = typeof matchMedia === "function" && matchMedia("(pointer: coarse)").matches;
  /* The controller owns transient interaction state; DrawingStore remains the sole owner of persisted drawing data. */
