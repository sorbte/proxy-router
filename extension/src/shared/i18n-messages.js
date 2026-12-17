/**
 * Combined English message table. Static markup strings and runtime t() strings
 * are kept in separate modules for readability; keys are Chinese source text.
 */
import { EN_STATIC } from './i18n-messages-static.js';
import { EN_APP } from './i18n-messages-app.js';

export const EN_MESSAGES = Object.freeze({ ...EN_STATIC, ...EN_APP });
