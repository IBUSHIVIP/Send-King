'use strict';

// Single source of truth for the version reported by the local API / UI.
// Electron sets SK_VERSION from app.getVersion(); the mobile bootstrap sets it
// from its bundled package.json; headless runs fall back to the repo package.
let version = process.env.SK_VERSION;
if (!version) {
  try {
    version = require('../../package.json').version;
  } catch {
    version = '1.1.0';
  }
}

module.exports = String(version);