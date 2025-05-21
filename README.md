# Homey App for Jellyfin Media Server

[![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)](https://opensource.org/licenses/MIT)  
Connect your Jellyfin Media Server to your Athom Homey Pro. Trigger Homey flows *from* Jellyfin events using webhooks, and control Jellyfin playback *from* Homey using Flow Actions.

---

## Features

### Webhook Triggers (Jellyfin → Homey)

Listens for webhook events sent by the [Jellyfin Server Webhooks plugin](https://jellyfin.org/docs/general/server/plugins/).

* **Media playback started:** Tokens: Media Title, User Name, Device Name
* **Media playback stopped:** Tokens: Media Title, User Name, Device Name
* **Media playback paused:** Tokens: Media Title, User Name, Device Name // not supported at this time from the webhook plugin
* **Media playback resumed:** Tokens: Media Title, User Name, Device Name // not supported at this time from the webhook plugin
* **New media added:** Token: Media Title
* **Media removed:** Token: Media Title

### Flow Actions (Homey → Jellyfin)

Send commands to your Jellyfin server using the Jellyfin API. Requires API Key configuration (see Setup).

* **Pause Jellyfin Playback:** Pauses the currently playing media on the first active, controllable session found.
* **Resume Jellyfin Playback:** Resumes playback on the first paused, controllable session found.
* **Refresh Library (optional):** Trigger a library refresh from Homey.

### Dashboard Widget

* **Recently Added Widget:** Dashboard widget showing recently added Jellyfin media titles with cover images.

---

## Requirements

* Athom Homey Pro (SDKv3 compatible firmware)
* Jellyfin Server installed and running
* **For Triggers:** The "Webhooks" plugin installed on Jellyfin Server
* **For Actions:** Network access from Homey Pro to your Jellyfin Server's address and port

---

## Setup Instructions

1. **Install this App:**  
   Install the "Jellyfin" app on your Homey Pro.

2. **Configure API Settings (for Actions):**
    * Open the Homey mobile app.
    * Go to Devices → Jellyfin app → App Settings.
    * Enter your full **Jellyfin Server Address** (including `http://` or `https://` and the port, e.g., `http://192.168.1.100:8096`).
    * Generate an **API Key** in Jellyfin Server (Dashboard → API Keys → Create API Key). Give it a name (e.g., "Homey"). Copy the generated key.
    * Paste the copied key into the **Jellyfin API Key** field in the Homey app settings.
    * Click "Save API Settings".

3. **Configure Webhook URL (for Triggers):**
    * In the same Homey app settings page, copy the **Your Homey Webhook URL**.
    * Go to your Jellyfin Server Dashboard → Plugins → Webhooks → Add Webhook.
    * Paste the copied URL into the "Webhook URL" field.
    * Add a custom header:  
      - Key: `Content-Type`  
      - Value: `application/json`
    * Select the **Events** you want to send to Homey (e.g., `PlaybackStart`, `PlaybackStop`, `LibraryNew`, etc.).
    * Save the webhook configuration in Jellyfin.

---

## Usage

### Triggers (When...)

* Create a new flow.
* Under "When...", choose "Jellyfin" and select the desired trigger event.
* Use the available tokens in subsequent cards.

### Actions (Then...)

* Create a new flow.
* Under "Then...", choose "Jellyfin" and select the desired action (e.g., "Pause Jellyfin Playback", "Resume Jellyfin Playback").
* Ensure API settings are configured correctly in the app settings.

### Widget

* Add the "Jellyfin Recently Added" widget to your Homey dashboard to see your latest movies with cover images.

---

## Troubleshooting

* **Triggers not firing:**  
  - Check Jellyfin Webhooks plugin setup (URL, enabled events, header).
  - Ensure the webhook is set to `Content-Type: application/json`.
  - Check Homey app logs for incoming webhook events.

* **Actions not working:**  
  - Verify Server Address and API Key are correct in Homey app settings.
  - Ensure Homey can reach the Jellyfin Server address on your network (no firewall blocking).
  - Check Homey app logs (`homey app run`) for errors during action execution.

* **Widget not updating:**  
  - Ensure API settings are correct and Homey can reach the Jellyfin server.
  - Check Homey app logs for errors in the widget API.
  - Use browser console (F12) to check for frontend errors.

---

## Contributing

This project is open source. Feel free to report issues or suggest improvements via the [GitHub Issues page](<Your-GitHub-Repo-URL>/issues).

---

## License

This project is licensed under the MIT License - see the [LICENSE](LICENSE) file for details.

---

## Author

* **Øystein Østre**
* <oystein.ostre@gmail.com>
* Based in Bergen, Norway 🇳🇴

