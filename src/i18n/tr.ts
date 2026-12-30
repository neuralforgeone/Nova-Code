// Turkish UI text, by English source string, one file per area. Write natural Turkish,
// not word-for-word ("Open a folder first" is "Önce bir klasör aç"); address the user
// with "sen" (informal, like the English).

import { TR_APP } from "./tr-app";
import { TR_CHAT } from "./tr-chat";
import { TR_SETTINGS } from "./tr-settings";
import { TR_WORK } from "./tr-work";
import { TR_MAP } from "./tr-map";
import { TR_MORE } from "./tr-more";
import { TR_MISC } from "./tr-misc";
import { TR_AGENT } from "./tr-agent";
import { TR_SESSIONS } from "./tr-sessions";
import { TR_COMPOSER } from "./tr-composer";
import { TR_STATUS } from "./tr-status";
import { TR_STORED } from "./tr-stored";

export const TR: Record<string, string> = { ...TR_APP, ...TR_CHAT, ...TR_SETTINGS, ...TR_WORK, ...TR_MAP, ...TR_MORE, ...TR_MISC, ...TR_AGENT, ...TR_SESSIONS, ...TR_COMPOSER, ...TR_STATUS, ...TR_STORED };
