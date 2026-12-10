# Contributing to Jellyfin for Homey

Thanks for wanting to help!

- **Bugs and ideas:** open an issue at https://github.com/oysteinostre/Jellyfin/issues. Include your Homey model and version, your Jellyfin version, and what you expected to happen.
- **Questions:** ask in the [Homey Community topic](https://community.homey.app/t/app-pro-jellyfin-control-and-automate-your-jellyfin-media-server/163350).
- **Pull requests:** welcome. Keep them small and focused, and run `npm test` and `homey app validate --level publish` before opening one.

## One rule: don't break existing users

This app has a few hundred users with flows built on it. Changes must be additive:

- Never rename or remove a flow card, argument, token or app setting.
- New arguments on existing cards must be optional.
- `test/fixtures/v1.3.0-public-surface.json` locks the existing flow cards; the tests fail if one changes.

## Development

```
npm install
npm test
homey app run      # run on your own Homey
```
