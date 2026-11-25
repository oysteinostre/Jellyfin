# Homey App for Jellyfin Media Server

[![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)](https://opensource.org/licenses/MIT)  
Connect your Jellyfin Media Server to your Athom Homey Pro. Trigger Homey flows *from* Jellyfin events using webhooks, and control Jellyfin playback *from* Homey using Flow Actions.

---

## Features

### Webhook Triggers (Jellyfin → Homey)

Listens for events sent by the Jellyfin Webhook plugin.

* **A player started / stopped streaming:** Media Title, User Name, Device Name, Item Type
* **A player paused / resumed streaming:** Media Title, User Name, Device Name, Item Type (needs "Playback Progress" in the Webhook plugin)
* **New media has been added:** Media Title, Item Type, Poster (image)
* **Media has been removed:** Media Title, Item Type
* **A plugin is updated or installed:** Plugin Name, Plugin Version
* **A Jellyfin server task finished:** Task Name, Status, Error Message (needs "Task Completed")
* **Someone failed to log in to Jellyfin:** User Name, Device Name, App, IP Address (needs "Authentication Failure")
* **A Jellyfin user was locked out:** User Name (needs "User Locked Out")
* **The Jellyfin server needs a restart** (needs "Pending Restart")
* **Jellyfin couldn't download subtitles:** Media Title, Item Type (needs "Subtitle Download Failure")

### Flow Conditions

* **Something / a movie / an episode / music is playing on Jellyfin** (paused players don't count)
* **[user] is playing something on Jellyfin**
* **[player] is paused**

### Flow Actions (Homey → Jellyfin)

Need the server address and API key in the app settings.

* **Pause Jellyfin playback** for a user on a device
* **Resume Jellyfin playback** (all players), or **for a user** on a device
* **Refresh Jellyfin library**
* **Reboot Jellyfin server**
* **Start Jellyfin server task** (picked from a list)
* **Play / Shuffle / Play an Instant Mix of [item] on [player]** (searches your library)
* **Stop playback**, **Skip to the next item**, **Go back to the previous item** on a player
* **Set the volume** and **Mute / unmute** a player (players that support remote volume)
* **Show a message on a Jellyfin screen** (one player or all connected players)

Players, users and items are picked from lists. A player must be connected to Jellyfin for these to work.

### Dashboard Widgets

* **Jellyfin Now Playing:** what is playing right now, with poster, user, device and progress. Can follow one user.
* **Jellyfin Recently Added:** the latest movies (or shows, episodes, albums) with their posters. You can pick the type, library and count.

### Devices (optional, since 1.4.0)

Devices are an extra. Everything above works without them, and nothing changes until you add one. They use the server address and API key from the app settings.

* **Jellyfin player:** one per Jellyfin client (TV, phone, Finamp...). Shows what is playing, with poster, position, volume and mute, and has play/pause, next and previous. Cards: started playing, stopped playing, reached a percentage of what's playing, connected, disconnected, is connected, play something, show a message.
* **Jellyfin server:** online status, active streams, how many are transcoding, restart pending and version. Cards: went offline, came back online, number of streams changed, is online, restart, scan all libraries, start a task.
* **Jellyfin user:** whether the user is watching (paused doesn't count), what and on which player. Cards: started watching, stopped watching, reached a percentage of what they're watching, is watching. Read-only: it never changes anything in Jellyfin.

The devices share one check of Jellyfin's sessions every 10 seconds, which only runs while at least one device is added. Playback webhooks make them update right away.

### Setup

See `README.txt` (shown in the Homey App Store) or the app's settings page for step-by-step instructions.

### Development

```
npm install
npm test                                  # unit tests (node:test)
npx homey app validate --level publish
npx homey app run                         # run on your own Homey
```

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

