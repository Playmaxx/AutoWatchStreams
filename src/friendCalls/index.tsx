/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 John99101
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import * as DataStore from "@api/DataStore";
import { showNotification } from "@api/Notifications";
import { definePluginSettings } from "@api/Settings";
import { debounce } from "@shared/debounce";
import { Logger } from "@utils/Logger";
import definePlugin, { OptionType } from "@utils/types";
import { chooseFile } from "@utils/web";
import type { User } from "@vencord/discord-types";
import { findByPropsLazy } from "@webpack";
import {
    ChannelRouter,
    ChannelStore,
    GuildStore,
    IconUtils,
    Menu,
    PermissionsBits,
    PermissionStore,
    PresenceStore,
    RelationshipStore,
    SelectedChannelStore,
    showToast,
    UsernameUtils,
    UserStore,
    VoiceStateStore
} from "@webpack/common";

const { selectVoiceChannel } = findByPropsLazy("selectVoiceChannel", "selectChannel");

// Discord fills in voice states shortly after it connects, which must not look like people joining.
const CONNECT_QUIET_MS = 15_000;

const settings = definePluginSettings({
    friends: {
        type: OptionType.CUSTOM,
        default: [] as string[]
    },
    soundVolume: {
        type: OptionType.SLIDER,
        description: "Volume of join sounds for friends without their own volume",
        markers: [0, 25, 50, 75, 100],
        default: 50,
        stickToMarkers: false
    },
    friendVolumes: {
        type: OptionType.CUSTOM,
        default: {} as Record<string, number>
    }
});

const STORE_KEY = "FriendCalls_sounds";
const MAX_SOUND_BYTES = 10 * 1024 * 1024;
// Keeps a full song from playing to the end.
const MAX_SOUND_MS = 10_000;
// Discord can play its own join sound a moment after the friend appears in the call.
const SKIP_JOIN_SOUND_MS = 5_000;

const logger = new Logger("FriendCalls");
const lastChannel = new Map<string, string>();
let sounds: Record<string, File> = {};
let quietUntil = Infinity;
let skipJoinSoundUntil = 0;

function getVisibleVoiceChannel(userId: string) {
    const channelId = VoiceStateStore.getVoiceStateForUser(userId)?.channelId;
    const channel = channelId ? ChannelStore.getChannel(channelId) : undefined;
    if (!channel || (!channel.isPrivate() && !PermissionStore.can(PermissionsBits.VIEW_CHANNEL, channel))) return;
    return channel;
}

const getVolume = (userId: string) => settings.store.friendVolumes[userId] ?? settings.store.soundVolume;

async function playSound(userId: string, file = sounds[userId]) {
    const audio = new Audio(URL.createObjectURL(file));
    audio.volume = getVolume(userId) / 100;
    audio.onpause = () => URL.revokeObjectURL(audio.src);
    try {
        await audio.play();
    } catch (error) {
        URL.revokeObjectURL(audio.src);
        throw error;
    }
    setTimeout(() => audio.pause(), MAX_SOUND_MS);
}

function onFriendMoved(userId: string, justJoined: boolean) {
    const channel = getVisibleVoiceChannel(userId);
    const user = UserStore.getUser(userId);
    if (!channel || !user || !RelationshipStore.isFriend(userId)) return;
    if (PresenceStore.getStatus(UserStore.getCurrentUser().id) === "dnd") return;

    const isMyCall = channel.id === SelectedChannelStore.getVoiceChannelId();
    if (sounds[userId] && (justJoined || isMyCall)) {
        if (isMyCall) skipJoinSoundUntil = Date.now() + SKIP_JOIN_SOUND_MS;
        playSound(userId).catch(error => logger.error("Could not play a join sound", error));
    }
    if (!justJoined || isMyCall || !settings.store.friends.includes(userId)) return;

    const guild = channel.guild_id ? GuildStore.getGuild(channel.guild_id) : undefined;
    showNotification({
        title: `${UsernameUtils.getName(user)} joined a call`,
        body: [channel.name, guild?.name].filter(Boolean).join(" in ") || "Direct call",
        icon: IconUtils.getUserAvatarURL(user),
        onClick: () => ChannelRouter.transitionToChannel(channel.id)
    });
}

function rememberChannel(userId: string) {
    const previous = lastChannel.get(userId);
    const current = VoiceStateStore.getVoiceStateForUser(userId)?.channelId ?? undefined;
    if (current) lastChannel.set(userId, current);
    else lastChannel.delete(userId);
    return { previous, current };
}

function checkFriends() {
    for (const userId of new Set([...settings.store.friends, ...Object.keys(sounds)])) {
        const { previous, current } = rememberChannel(userId);
        if (current && current !== previous && Date.now() > quietUntil) onFriendMoved(userId, !previous);
    }
}

function toggleFriend(userId: string) {
    const { friends } = settings.store;
    // Someone already in a call has not just joined it.
    rememberChannel(userId);
    settings.store.friends = friends.includes(userId) ? friends.filter(id => id !== userId) : [...friends, userId];
}

async function chooseSound(userId: string) {
    const file = await chooseFile("audio/*");
    if (!file) return;
    if (file.size > MAX_SOUND_BYTES) {
        showToast({ text: "That sound is over 10 MB. Pick a shorter one", variant: "critical" });
        return;
    }

    try {
        // Also lets the user hear their choice.
        await playSound(userId, file);
    } catch (error) {
        logger.error("Could not play the chosen sound", error);
        showToast({ text: "Discord cannot play that file. Try an MP3", variant: "critical" });
        return;
    }
    rememberChannel(userId);
    await saveSounds({ ...sounds, [userId]: file });
}

async function saveSounds(newSounds: typeof sounds) {
    try {
        await DataStore.set(STORE_KEY, newSounds);
        sounds = newSounds;
        showToast({ text: "Join sounds updated", variant: "success" });
    } catch (error) {
        logger.error("Could not save join sounds", error);
        showToast({ text: "Could not save that change", variant: "critical" });
    }
}

export default definePlugin({
    name: "FriendCalls",
    description: "Right-click a friend to join the call they are in, or to get an alert or your own sound when they join one",
    authors: [{ name: "John99101", id: 0n }],
    enabledByDefault: true,
    settings,

    contextMenus: {
        "user-context"(children, props?: { user?: User; }) {
            const { friends } = settings.use(["friends"]);
            const userId = props?.user?.id;
            if (!userId || !RelationshipStore.isFriend(userId)) return;

            const sound = sounds[userId];
            const channel = getVisibleVoiceChannel(userId);
            const canJoin = channel
                && channel.id !== SelectedChannelStore.getVoiceChannelId()
                && (channel.isPrivate() || PermissionStore.can(PermissionsBits.CONNECT, channel));

            children.push(
                <Menu.MenuGroup key="vc-friend-calls">
                    {canJoin && (
                        <Menu.MenuItem
                            id="vc-friend-calls-join"
                            label="Join Their Call"
                            action={() => selectVoiceChannel(channel.id)}
                        />
                    )}
                    <Menu.MenuCheckboxItem
                        id="vc-friend-calls-notify"
                        label="Notify When They Join a Call"
                        checked={friends.includes(userId)}
                        action={() => toggleFriend(userId)}
                    />
                    <Menu.MenuItem id="vc-friend-calls-sound" label="Join Sound">
                        <Menu.MenuItem
                            id="vc-friend-calls-sound-choose"
                            label={sound ? `Change (${sound.name})` : "Choose MP3"}
                            action={() => chooseSound(userId)}
                        />
                        {sound && (
                            <Menu.MenuItem
                                id="vc-friend-calls-sound-play"
                                label="Play"
                                action={() => playSound(userId).catch(error => logger.error("Could not play a join sound", error))}
                            />
                        )}
                        {sound && (
                            <Menu.MenuControlItem
                                id="vc-friend-calls-sound-volume"
                                label="Volume"
                                control={(props, ref) => (
                                    <Menu.MenuSliderControl
                                        ref={ref}
                                        {...props}
                                        minValue={0}
                                        maxValue={100}
                                        value={getVolume(userId)}
                                        onChange={debounce((value: number) => {
                                            settings.store.friendVolumes = { ...settings.store.friendVolumes, [userId]: value };
                                        }, 100)}
                                        renderValue={(value: number) => `${Math.round(value)}%`}
                                    />
                                )}
                            />
                        )}
                        {sound && (
                            <Menu.MenuItem
                                id="vc-friend-calls-sound-remove"
                                label="Remove"
                                color="danger"
                                action={() => {
                                    const { [userId]: _, ...others } = sounds;
                                    saveSounds(others);
                                }}
                            />
                        )}
                    </Menu.MenuItem>
                </Menu.MenuGroup>
            );
        }
    },

    patches: [{
        find: "ensureAudio(){",
        replacement: {
            match: /(?<=\bplay\(\)\{)(?=this\.ensureAudio\(\))/,
            replace: "if($self.shouldSkipSound(this.name))return;"
        }
    }],

    // Lets a friend's own sound replace Discord's join sound, once per join.
    shouldSkipSound(name: string) {
        if (!name.endsWith("user_join")) return false;
        // Discord may play its sound before our store listener has seen the friend join.
        checkFriends();
        const skip = Date.now() < skipJoinSoundUntil;
        skipJoinSoundUntil = 0;
        return skip;
    },

    flux: {
        CONNECTION_OPEN() {
            quietUntil = Date.now() + CONNECT_QUIET_MS;
        }
    },

    async start() {
        quietUntil = Date.now() + CONNECT_QUIET_MS;
        VoiceStateStore.addChangeListener(checkFriends);
        sounds = await DataStore.get(STORE_KEY) ?? {};
        // Record who is already in a call, in case the plugin was enabled while Discord was running.
        checkFriends();
    },

    stop() {
        VoiceStateStore.removeChangeListener(checkFriends);
        quietUntil = Infinity;
        lastChannel.clear();
    }
});
