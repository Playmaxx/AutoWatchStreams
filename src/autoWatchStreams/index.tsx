/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Playmaxx and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { findGroupChildrenByChildId } from "@api/ContextMenu";
import { definePluginSettings, migratePluginSettings } from "@api/Settings";
import { Devs } from "@utils/constants";
import { Logger } from "@utils/Logger";
import definePlugin, { OptionType } from "@utils/types";
import type { ApplicationStream, Channel, Participant } from "@vencord/discord-types";
import { ParticipantType } from "@vencord/discord-types/enums";
import {
    ApplicationStreamingStore,
    AuthenticationStore,
    ChannelRTCStore,
    ChannelStore,
    FluxDispatcher,
    Menu,
    RTCConnectionStore,
    SelectedChannelStore
} from "@webpack/common";

const logger = new Logger("AutoWatchStreams");

migratePluginSettings("AutoWatchStreams", "AutoCallStreams");

const settings = definePluginSettings({
    automatic: {
        type: OptionType.BOOLEAN,
        description: "Automatically watch call streams and hide voice-only tiles and your own screen share",
        default: true,
        onChange: scheduleSync
    },
    directMessages: {
        type: OptionType.BOOLEAN,
        description: "Run in one-to-one calls",
        default: true,
        onChange: scheduleSync
    },
    groupDMs: {
        type: OptionType.BOOLEAN,
        description: "Run in group DM calls",
        default: true,
        onChange: scheduleSync
    },
    serverVoice: {
        type: OptionType.BOOLEAN,
        description: "Run in server voice and stage channels",
        default: true,
        onChange: scheduleSync
    }
});

interface CallSession {
    channelId: string;
    streamKeyPrefix: string;
    handledStreams: Set<string>;
    previousVisibility?: { voiceOnlyHidden: boolean; ownStreamHidden: boolean; };
}

let call: CallSession | undefined;
let pendingSync: ReturnType<typeof setTimeout> | undefined;
let running = false;

function isSupportedChannel(channel: Channel | undefined): channel is Channel {
    return !!(channel?.isPrivate() || channel?.isGuildVoice() || channel?.isGuildStageVoice());
}

function getCallType(channel: Channel) {
    if (channel.isDM()) return { setting: "directMessages", label: "Auto Watch in DMs" } as const;
    if (channel.isGroupDM()) return { setting: "groupDMs", label: "Auto Watch in Group DMs" } as const;
    return { setting: "serverVoice", label: "Auto Watch in Servers" } as const;
}

function isAutomatic(channel: Channel) {
    return settings.store.automatic && settings.store[getCallType(channel).setting];
}

function setHidden(
    channelId: string,
    visibility: { voiceOnlyHidden: boolean; ownStreamHidden: boolean; }
) {
    if (ChannelRTCStore?.getVoiceParticipantsHidden(channelId) !== visibility.voiceOnlyHidden) {
        void FluxDispatcher.dispatch({
            type: "CHANNEL_RTC_UPDATE_VOICE_PARTICIPANTS_HIDDEN",
            channelId,
            voiceParticipantsHidden: visibility.voiceOnlyHidden
        }).catch(error => logger.error("Could not change voice participant visibility", error));
    }
    if (ApplicationStreamingStore?.isSelfStreamHidden(channelId) !== visibility.ownStreamHidden) {
        void FluxDispatcher.dispatch({
            type: "STREAM_UPDATE_SELF_HIDDEN",
            channelId,
            selfStreamHidden: visibility.ownStreamHidden
        }).catch(error => logger.error("Could not change own stream visibility", error));
    }
}

function restoreVisibility(session: CallSession | undefined) {
    if (!session?.previousVisibility) return;
    const { channelId, previousVisibility } = session;
    session.previousVisibility = undefined;

    // Restore only the switches that automation changed.
    setHidden(channelId, {
        voiceOnlyHidden: previousVisibility.voiceOnlyHidden && ChannelRTCStore.getVoiceParticipantsHidden(channelId),
        ownStreamHidden: previousVisibility.ownStreamHidden && ApplicationStreamingStore.isSelfStreamHidden(channelId)
    });
}

function syncCall() {
    const channelId = SelectedChannelStore?.getVoiceChannelId();
    const channel = channelId ? ChannelStore?.getChannel(channelId) : undefined;
    if (!isSupportedChannel(channel)) {
        restoreVisibility(call);
        call = undefined;
        return;
    }

    if (call?.channelId !== channel.id) {
        restoreVisibility(call);
        const streamKeyPrefix = channel.isPrivate() ? `call:${channel.id}:` : `guild:${channel.guild_id}:${channel.id}:`;
        call = { channelId: channel.id, streamKeyPrefix, handledStreams: new Set() };
    }

    const automatic = isAutomatic(channel);
    if (!automatic) restoreVisibility(call);
    if (!ApplicationStreamingStore || !ChannelRTCStore) return;

    const connected = RTCConnectionStore?.getChannelId() === channel.id && RTCConnectionStore.isConnected();
    if (connected && automatic && !call.previousVisibility) {
        call.previousVisibility = {
            voiceOnlyHidden: ChannelRTCStore.getVoiceParticipantsHidden(channel.id),
            ownStreamHidden: ApplicationStreamingStore.isSelfStreamHidden(channel.id)
        };
        setHidden(channel.id, { voiceOnlyHidden: true, ownStreamHidden: true });
    }

    const currentUserId = AuthenticationStore?.getId();
    if (!currentUserId) return;
    const { streamKeyPrefix, handledStreams } = call;
    const ownStreamKey = streamKeyPrefix + currentUserId;
    const liveStreams = new Set(
        ApplicationStreamingStore.getAllApplicationStreamsForChannel(channel.id)
            .map(stream => streamKeyPrefix + stream.ownerId)
    );
    // The call's tiles also include previews that are missing from the application stream list.
    for (const { id, stream } of ChannelRTCStore.getStreamParticipants(channel.id)) {
        if (id.startsWith(streamKeyPrefix) && stream.ownerId !== currentUserId) liveStreams.add(id);
    }
    liveStreams.delete(ownStreamKey);
    for (const key of handledStreams) {
        if (!liveStreams.has(key)) handledStreams.delete(key);
    }
    for (const key of liveStreams) {
        if (handledStreams.has(key)) continue;
        const activeStream = ApplicationStreamingStore.getActiveStreamForStreamKey(key) as (ApplicationStream & { state: string; }) | null;
        if (activeStream && activeStream.state !== "ENDED" && activeStream.state !== "FAILED") {
            handledStreams.add(key);
            continue;
        }
        if (!connected || !automatic || ApplicationStreamingStore.isStreamMarkedFull(key)) continue;
        handledStreams.add(key);
        void FluxDispatcher.dispatch({ type: "STREAM_WATCH", streamKey: key, allowMultiple: true }).catch(error => {
            handledStreams.delete(key);
            logger.error("Could not start watching a stream", error);
        });
    }
}

function scheduleSync() {
    if (!running || pendingSync !== undefined) return;
    // The native actions dispatch Flux events. Let the current dispatch finish first.
    pendingSync = setTimeout(() => {
        pendingSync = undefined;
        try {
            syncCall();
        } catch (error) {
            logger.error("Could not update call automation", error);
        }
    }, 0);
}

export default definePlugin({
    name: "AutoWatchStreams",
    description: "Automatically watches streams in one-to-one calls, group DMs, and server voice channels, and hides voice-only participants and your own screen share",
    authors: [Devs.Playmaxx],
    enabledByDefault: true,
    settings,

    contextMenus: {
        "more-settings-context"(children, props?: { channel?: Channel; }) {
            // Re-render the checkboxes when a setting changes.
            settings.use();
            const voiceId = SelectedChannelStore?.getVoiceChannelId();
            const channel = voiceId ? ChannelStore?.getChannel(voiceId) : undefined;
            if (!isSupportedChannel(channel)) return;
            if (props?.channel && props.channel.id !== voiceId) return;

            const { setting, label } = getCallType(channel);
            const items = [
                <Menu.MenuCheckboxItem
                    id="vc-auto-watch-streams"
                    key="vc-auto-watch-streams"
                    label="Auto Watch Streams"
                    checked={settings.store.automatic}
                    action={() => settings.store.automatic = !settings.store.automatic}
                />,
                <Menu.MenuCheckboxItem
                    id="vc-auto-watch-streams-call-type"
                    key="vc-auto-watch-streams-call-type"
                    label={label}
                    checked={settings.store[setting]}
                    disabled={!settings.store.automatic}
                    action={() => settings.store[setting] = !settings.store[setting]}
                />
            ];
            const group = findGroupChildrenByChildId("no-video-hide", children);
            if (group) {
                const index = group.findIndex(child => child?.props.id === "no-video-hide");
                group.splice(index + 1, 0, ...items);
            } else {
                children.push(<Menu.MenuGroup key="vc-auto-watch-streams-group">{items}</Menu.MenuGroup>);
            }
        }
    },

    patches: [{
        // Keep remote stream previews visible while voice-only participant tiles are hidden.
        find: /getFilteredParticipants\(\i\)\{.{0,100}\.FILTERED/,
        replacement: {
            match: /(getFilteredParticipants\((\i)\)\{let \i=[^;]{1,60};return \i\[\2\]\?)(\i\.toArray\(\i\.\i\.FILTERED\)):(\i\.toArray\(\i\.\i\.NOT_POPPED_OUT\))/,
            replace: "$1$self.withStreamPreviews($2,$3,$4):$4"
        }
    }],

    withStreamPreviews(channelId: string, filtered: Participant[], participants: Participant[]) {
        const channel = ChannelStore?.getChannel(channelId);
        if (!running || !channel || !isAutomatic(channel) || call?.channelId !== channelId) return filtered;

        const currentUserId = AuthenticationStore?.getId();
        if (!currentUserId) return filtered;

        const visibleIds = new Set(filtered.map(participant => participant.id));
        return participants.filter(participant => visibleIds.has(participant.id) ||
            (participant.type === ParticipantType.STREAM && participant.stream.ownerId !== currentUserId));
    },

    flux: {
        CONNECTION_OPEN: scheduleSync,
        CHANNEL_SELECT: scheduleSync,
        VOICE_CHANNEL_SELECT: scheduleSync,
        VOICE_STATE_UPDATES: scheduleSync,
        RTC_CONNECTION_STATE: scheduleSync,
        STREAM_CREATE: scheduleSync,
        STREAM_UPDATE: scheduleSync,
        STREAM_DELETE: scheduleSync,
        STREAM_WATCH: scheduleSync,
        STREAM_CLOSE({ streamKey }: { streamKey: string; }) {
            if (call && streamKey.startsWith(call.streamKeyPrefix)) call.handledStreams.add(streamKey);
            scheduleSync();
        }
    },

    start() {
        running = true;
        scheduleSync();
    },

    stop() {
        running = false;
        clearTimeout(pendingSync);
        pendingSync = undefined;
        restoreVisibility(call);
        call = undefined;
    }
});
