'use strict';

const SETUP_MESSAGE = 'Enter your Jellyfin server address and API key in the Jellyfin app settings first.';

/**
 * Sets a capability only when the value changed, so Homey doesn't log or redraw needlessly.
 * Null values are skipped for capabilities that can't be empty.
 */
async function setValue(device, capability, value) {
  if (!device.hasCapability(capability)) return;
  if (value === undefined) return;
  if (device.getCapabilityValue(capability) === value) return;
  await device.setCapabilityValue(capability, value)
    .catch(error => device.error(`Could not set ${capability}:`, error.message));
}

function hasSettings(app) {
  return !!(app.getServerAddress() && app.getApiKey());
}

/**
 * Throws a message that makes sense in the pairing window when the app isn't set up yet.
 */
function requireSettingsForPairing(app) {
  if (!hasSettings(app)) throw new Error(SETUP_MESSAGE);
}

/**
 * Turns low-level fetch errors into something readable in the pairing window.
 */
function pairingError(error) {
  const message = error && error.message ? error.message : String(error);
  if (/401|403/.test(message)) return new Error('Jellyfin did not accept the API key. Check it in the Jellyfin app settings.');
  return new Error(`Could not reach your Jellyfin server: ${message}`);
}

module.exports = {
  SETUP_MESSAGE, setValue, hasSettings, requireSettingsForPairing, pairingError,
};
