Connect Homey to your Jellyfin Media Server.

Jellyfin can tell Homey when something happens, like when someone starts, pauses or stops playing media, or when a new movie or episode is added (with its poster). Jellyfin can also tell Homey when a server task finishes, when someone fails to log in, or when the server needs a restart.

Homey can check whether something is playing, whether a user is watching, or whether a player is paused. Homey can also control Jellyfin: play a movie, album or playlist on a player, pause, resume, stop, skip, set the volume, show a message on your TV, refresh the library, run a server task or reboot the server. Two dashboard widgets show what is playing now and what was added recently.

New in 1.4.0, and optional: add your Jellyfin players, your server and your Jellyfin users as Homey devices, under Devices > + > Jellyfin. Players show what is playing and can be controlled, the server shows whether it is online and how many streams are running, and users show whether they are watching. Set up the app (below) first. Nothing changes for you unless you add a device.

Webhook setup (Jellyfin -> Homey)
1. In Jellyfin, open Dashboard > Plugins > Catalog, install Webhook and restart Jellyfin.
2. In Homey, open Apps > Jellyfin > Configure and copy the webhook URL.
3. In Jellyfin, open Dashboard > Plugins > Webhook and click Add Generic Destination. Paste the URL into Webhook Url.
4. Tick the notification types you want: Item Added, Item Deleted, Playback Start, Playback Stop, Playback Progress (needed for the pause/resume triggers), Plugin Installed, Plugin Updated, Task Completed, Authentication Failure, User Locked Out, Pending Restart and Subtitle Download Failure.
5. Tick Send All Properties (ignores template).
6. Under Headers, click Add Request Header. Key: Content-Type. Value: application/json.
7. Save.

API setup (Homey -> Jellyfin)
1. In Jellyfin, open Dashboard > API Keys, click + and copy the new key.
2. In Homey, open Apps > Jellyfin > Configure. Enter your Jellyfin address (for example http://192.168.1.100:8096) and the key, then save.

Then set up some Flows!
