'use strict';

// Define the required function that Homey's environment will call
function onHomeyReady(Homey) {
  console.log('onHomeyReady function called.');

  // --- Webhook URL Elements & Logic ---
  const urlDisplayElement = document.getElementById('webhook-url-display');
  const copyButton = document.getElementById('copy-button');
  const copyFeedbackElement = document.getElementById('copy-feedback');
  let webhookUrl = null;

  function displayWebhookMessage(message, isError = false) {
    if (!urlDisplayElement) { console.error('urlDisplayElement not found'); return; }
    urlDisplayElement.textContent = message;
    urlDisplayElement.classList.toggle('error', isError);
    if (copyButton) { copyButton.disabled = isError || !webhookUrl; }
  }

  function loadWebhookUrl() {
  console.log('Attempting to fetch webhook URL...');
  Homey.api('GET', '/webhookurl', null, (err, url) => {
    if (err) {
        console.error('Error fetching webhook URL:', err);
        const errorMsg = `Error fetching URL: ${err.message || err}. Check app logs.`;
        displayWebhookMessage(errorMsg, true);
        webhookUrl = null;
      } else if (url && typeof url === 'string' && url.startsWith('https://') && url.includes('.connect.athom.com/api/app/')) {
        console.log('Successfully fetched webhook URL:', url);
        webhookUrl = url;
        displayWebhookMessage(webhookUrl);
        if (copyButton) copyButton.disabled = false;
      } else {
        console.error('Received invalid data from backend:', url);
        const displayMsg = typeof url === 'string' ? url : "Received invalid data from app.";
        displayWebhookMessage(displayMsg, true);
        webhookUrl = null;
      }
  });
  }
  loadWebhookUrl();

  // --- Opt-in webhook secret ---
  const secretToggle = document.getElementById('webhook-secret-toggle');
  const secretFeedback = document.getElementById('secret-feedback');

  function showSecretFeedback(message, isError = false) {
    if (!secretFeedback) return;
    secretFeedback.textContent = message;
    secretFeedback.className = isError ? 'save-feedback error' : 'save-feedback success';
  }

  function generateSecret() {
    const bytes = new Uint8Array(24);
    window.crypto.getRandomValues(bytes);
    return Array.from(bytes, b => b.toString(16).padStart(2, '0')).join('');
  }

  if (secretToggle) {
    Homey.get('webhookSecret', (err, value) => {
      if (!err) secretToggle.checked = !!value;
    });

    secretToggle.addEventListener('change', () => {
      const enable = secretToggle.checked;
      const done = (err) => {
        if (err) {
          secretToggle.checked = !enable;
          showSecretFeedback('Could not save the setting.', true);
          return;
        }
        showSecretFeedback(enable
          ? 'Secret turned on. Copy the new URL into Jellyfin.'
          : 'Secret turned off. Copy the URL into Jellyfin again.');
        loadWebhookUrl();
      };
      if (enable) {
        Homey.set('webhookSecret', generateSecret(), done);
      } else {
        Homey.unset('webhookSecret', done);
      }
    });
  }

  if (copyButton && urlDisplayElement) {
    copyButton.addEventListener('click', () => {
        console.log('Copy button clicked. URL to copy:', webhookUrl);
        if (!webhookUrl) { return; }
        navigator.clipboard.writeText(webhookUrl)
          .then(() => {
            console.log('Webhook URL copied successfully.');
            if (copyFeedbackElement) {
              copyFeedbackElement.textContent = 'Copied!';
              setTimeout(() => { copyFeedbackElement.textContent = ''; }, 3000);
            }
          })
          .catch(copyErr => {
            console.error('Copy failed:', copyErr);
            if (copyFeedbackElement) copyFeedbackElement.textContent = 'Copy failed, select the URL and copy it manually.';
          });
    });
  } else { }

  const serverAddressInput = document.getElementById('server-address');
  const apiKeyInput = document.getElementById('api-key');
  const saveApiButton = document.getElementById('save-api-settings-button');
  const saveFeedbackElement = document.getElementById('save-feedback');

  function displaySaveFeedback(message, isError = false) {
      if (!saveFeedbackElement) { console.error('saveFeedbackElement not found'); return; }
      saveFeedbackElement.textContent = message;
      saveFeedbackElement.className = isError ? 'save-feedback error' : 'save-feedback success';
      setTimeout(() => {
          saveFeedbackElement.textContent = '';
          saveFeedbackElement.className = 'save-feedback';
      }, 4000);
  }

  console.log('Loading existing API settings individually...');
  if (serverAddressInput && apiKeyInput) {
      // 1. Get serverAddress
      Homey.get('serverAddress', (err1, addressValue) => {
          if (err1) {
              console.error('Error loading serverAddress setting:', err1);
              // Display error, but maybe don't block loading the other key
              displaySaveFeedback('Error loading Server Address setting.', true);
              // Continue to try loading the API key anyway
          } else {
              console.log('Loaded serverAddress:', addressValue);
              serverAddressInput.value = addressValue || ''; // Populate input
          }

          // 2. Get apiKey (nested inside the first callback)
          Homey.get('apiKey', (err2, apiKeyValue) => {
              if (err2) {
                  console.error('Error loading apiKey setting:', err2);
                  displaySaveFeedback('Error loading API Key setting.', true);
              } else {
                  console.log('Loaded apiKey: [REDACTED]'); // Don't log the actual key value
                  apiKeyInput.value = apiKeyValue || ''; // Populate input
              }
              console.log('Finished loading individual API settings.');
          });
      });
  } else {
      console.error('Cannot load settings: Input fields not found.');
  }


  // Add listener for the Save API Settings button
  if (saveApiButton) {
      saveApiButton.addEventListener('click', () => {
          console.log('Save API Settings button clicked.');
          saveFeedbackElement.className = 'save-feedback';
          saveFeedbackElement.textContent = 'Saving...';
          const serverAddress = serverAddressInput ? serverAddressInput.value.trim() : '';
          const apiKey = apiKeyInput ? apiKeyInput.value.trim() : '';
          if (!serverAddress || !apiKey) {
              displaySaveFeedback('Both fields are required.', true);
              return;
          }
          if (!serverAddress.startsWith('http://') && !serverAddress.startsWith('https://')) {
              displaySaveFeedback('Server address must start with http:// or https://', true);
              return;
          }
          console.log(`Saving serverAddress: ${serverAddress}`);
          Homey.set('serverAddress', serverAddress, (err1) => {
              if (err1) {
                  displaySaveFeedback('Failed to save Server Address.', true);
                  return;
              }
              console.log(`Saving apiKey: [REDACTED]`);
              Homey.set('apiKey', apiKey, (err2) => {
                  if (err2) {
                      displaySaveFeedback('Failed to save API Key.', true);
                  } else {
                      displaySaveFeedback('Successfully saved.', false);
                  }
              });
          });
      });
  } else {
      console.warn('Save API Settings button not found.');
  }

  // --- Tell Homey the settings page is ready ---
  console.log('Calling Homey.ready()...');
  Homey.ready();

}
