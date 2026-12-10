import { $ } from '../core/bootstrap.js';
export const btnAlert = $('btnAlert');
export const alertPanel = document.createElement('div');
alertPanel.id = 'alertPanel';
alertPanel.setAttribute('role', 'dialog');
alertPanel.setAttribute('aria-label', 'Price alerts');
alertPanel.hidden = true;
document.body.append(alertPanel);
