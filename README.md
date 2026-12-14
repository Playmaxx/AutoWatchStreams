# AutoWatchStreams

> Vibe-coded with AI assistance. Use at your own risk. Review the source code before running the installer or using the plugin.

AutoWatchStreams is a plugin for [Vencord](https://vencord.dev/) that automatically opens screen shares in your current Discord call. It supports one-to-one calls, group DMs, and server voice channels.

Use **Auto Watch Streams** in the call's **⋯** menu. When enabled, it opens incoming screen shares in parallel and hides voice-only participants and your own screen share in your view. Your last On or Off choice is saved.

The checkbox below it turns auto-watching on or off for the kind of call you are in: DMs, group DMs, or servers. All three are on by default and can also be changed in the plugin's settings.

## Other plugins in this repo

- **FriendCalls:** right-click a friend and choose **Join Their Call** to go straight to the voice channel they are in, or **Notify When They Join a Call** to get an alert. You only see calls in channels you have access to, and alerts stay quiet while you are on Do Not Disturb. **Join Sound** sets an MP3 for that friend, which plays when they join a call or enter yours. In your call it replaces Discord's own join sound. Each friend's sound has its own volume slider in the same menu. Sounds stop after 10 seconds.
- **StickerBox:** a button next to the chat bar that holds your own pictures and GIFs. Click one to send it as a normal image, without Nitro. Add pictures from your PC, or right-click one in a chat and choose **Save to Sticker Box**. They are stored on your PC, up to 10 MB each.

Each plugin can be turned off on its own in Vencord's plugin settings.

## Install on Windows

> The prebuilt ZIP does not include FriendCalls, StickerBox or the DM, group DM and server switches yet. Until it is rebuilt, build them from the source in `src`.

1. Open [Install AutoWatchStreams.bat](./Install%20AutoWatchStreams.bat) and click **Download raw file**.
2. Fully quit Discord using its icon next to the Windows clock, then double-click the BAT.
3. Open Discord and find **Auto Watch Streams** in the call's **⋯** menu.

The BAT downloads the prebuilt Windows package and uses the official Vencord installer. It installs under `%LOCALAPPDATA%\AutoWatchStreams`. The plugin is enabled by default on new installs. Saved settings carry over.

You can download and run the BAT without signing into GitHub.

## Update

Quit Discord and run the same BAT again. It downloads the current build from `main` and reapplies it to Discord. This build uses the BAT for updates and ships with Vencord's built-in updater disabled.

## Source

The [plugin source](./src/autoWatchStreams/index.tsx) is available under GPL-3.0-or-later. The [Windows package](./AutoWatchStreams-Windows.zip) includes the matching Vencord source and license in `Vencord-Source.zip`. This custom build is based on Vencord 1.15.22 (`d2ca11f`), modified on December 12, 2026 to include AutoWatchStreams and use the BAT for updates.
