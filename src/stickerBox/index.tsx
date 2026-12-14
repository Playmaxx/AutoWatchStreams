/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 John99101
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import "./styles.css";

import { ChatBarButton, ChatBarButtonFactory } from "@api/ChatButtons";
import { findGroupChildrenByChildId, NavContextMenuPatchCallback } from "@api/ContextMenu";
import * as DataStore from "@api/DataStore";
import { Paragraph } from "@components/Paragraph";
import { classNameFactory } from "@utils/css";
import { Logger } from "@utils/Logger";
import definePlugin, { IconComponent } from "@utils/types";
import { chooseFile } from "@utils/web";
import type { Channel, CloudUpload as TCloudUpload, RenderModalProps } from "@vencord/discord-types";
import { CloudUploadPlatform } from "@vencord/discord-types/enums";
import { findLazy } from "@webpack";
import {
    Constants,
    FluxDispatcher,
    Menu,
    MessageActions,
    Modal,
    openModal,
    PendingReplyStore,
    PermissionsBits,
    PermissionStore,
    RestAPI,
    showToast,
    SnowflakeUtils,
    useEffect,
    useState
} from "@webpack/common";

interface Sticker {
    id: string;
    blob: Blob;
}

const CloudUpload: typeof TCloudUpload = findLazy(m => m.prototype?.trackUploadFinished);

const cl = classNameFactory("vc-stickerbox-");
const logger = new Logger("StickerBox");

const STORE_KEY = "StickerBox_stickers";
const IMAGE_TYPES = ["image/png", "image/jpeg", "image/gif", "image/webp"];
// Upload limit without Nitro.
const MAX_BYTES = 10 * 1024 * 1024;

async function saveSticker(blob: Blob) {
    const problem = !IMAGE_TYPES.includes(blob.type)
        ? "Only PNG, JPG, GIF and WebP pictures can be saved"
        : blob.size > MAX_BYTES
            ? "That picture is over 10 MB, so it could not be sent without Nitro"
            : undefined;
    if (problem) {
        showToast({ text: problem, variant: "critical" });
        return;
    }

    try {
        await DataStore.update<Sticker[]>(STORE_KEY, (stickers = []) => [{ id: crypto.randomUUID(), blob }, ...stickers]);
        showToast({ text: "Saved to your sticker box", variant: "success" });
    } catch (error) {
        logger.error("Could not save the sticker", error);
        showToast({ text: "Could not save that picture", variant: "critical" });
    }
}

function getOriginalUrl(src: string) {
    const url = new URL(src);
    // Discord's preview links ask for a smaller, sometimes still, copy.
    if (url.hostname.endsWith(".discordapp.net")) {
        for (const param of ["width", "height", "format", "quality"]) url.searchParams.delete(param);
    }
    return url.href;
}

async function saveFromUrls(urls: string[]) {
    for (const url of urls) {
        try {
            const res = await fetch(getOriginalUrl(url));
            if (!res.ok) throw new Error(`Download failed with status ${res.status}`);
            return await saveSticker(await res.blob());
        } catch (error) {
            logger.warn("Could not download a picture", error);
        }
    }
    showToast({ text: "Could not download that picture. Save it to your PC and add it from the sticker box", variant: "critical" });
}

function sendSticker({ blob }: Sticker, channelId: string) {
    const onError = (error: unknown) => {
        logger.error("Could not send the sticker", error);
        showToast({ text: "Could not send that picture", variant: "critical" });
    };

    const reply = PendingReplyStore.getPendingReply(channelId);
    if (reply) FluxDispatcher.dispatch({ type: "DELETE_PENDING_REPLY", channelId });

    const upload = new CloudUpload({
        file: new File([blob], `sticker.${blob.type.split("/")[1]}`, { type: blob.type }),
        isThumbnail: false,
        platform: CloudUploadPlatform.WEB
    }, channelId);

    upload.on("complete", () => {
        RestAPI.post({
            url: Constants.Endpoints.MESSAGES(channelId),
            body: {
                channel_id: channelId,
                content: "",
                nonce: SnowflakeUtils.fromTimestamp(Date.now()),
                sticker_ids: [],
                type: 0,
                attachments: [{ id: "0", filename: upload.filename, uploaded_filename: upload.uploadedFilename }],
                message_reference: reply ? MessageActions.getSendMessageOptionsForReply(reply)?.messageReference : null
            }
        }).catch(onError);
    });
    upload.on("error", () => onError(upload.error));
    upload.upload();
}

function StickerTile({ sticker, onSend, onRemove }: { sticker: Sticker; onSend(): void; onRemove(): void; }) {
    const [url, setUrl] = useState<string>();

    useEffect(() => {
        const objectUrl = URL.createObjectURL(sticker.blob);
        setUrl(objectUrl);
        return () => URL.revokeObjectURL(objectUrl);
    }, [sticker.blob]);

    return (
        <div className={cl("tile")}>
            <button className={cl("send")} aria-label="Send this sticker" onClick={onSend}>
                <img src={url} alt="" />
            </button>
            <button className={cl("remove")} aria-label="Remove this sticker" onClick={onRemove}>✕</button>
        </div>
    );
}

function StickerBoxModal({ channel, ...props }: RenderModalProps & { channel: Channel; }) {
    const [stickers, setStickers] = useState<Sticker[]>();

    const reload = () => DataStore.get<Sticker[]>(STORE_KEY).then(saved => setStickers(saved ?? []));
    useEffect(() => void reload(), []);

    return (
        <Modal
            {...props}
            title="Sticker Box"
            actions={[{
                text: "Add from PC",
                variant: "primary",
                async onClick() {
                    const file = await chooseFile(IMAGE_TYPES.join(","));
                    if (!file) return;
                    await saveSticker(file);
                    await reload();
                }
            }]}
        >
            {stickers?.length === 0 && (
                <Paragraph>Nothing here yet. Add a picture from your PC, or right-click one in a chat and choose Save to Sticker Box.</Paragraph>
            )}
            <div className={cl("grid")}>
                {stickers?.map(sticker => (
                    <StickerTile
                        key={sticker.id}
                        sticker={sticker}
                        onSend={() => {
                            sendSticker(sticker, channel.id);
                            props.onClose();
                        }}
                        onRemove={async () => {
                            await DataStore.update<Sticker[]>(STORE_KEY, (saved = []) => saved.filter(s => s.id !== sticker.id));
                            await reload();
                        }}
                    />
                ))}
            </div>
        </Modal>
    );
}

const StickerBoxIcon: IconComponent = ({ height = 20, width = 20, className }) => (
    <svg aria-hidden="true" width={width} height={height} className={className} viewBox="0 0 24 24">
        <path fill="currentColor" d="M4 3h16a1 1 0 0 1 1 1v4a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1V4a1 1 0 0 1 1-1Zm0 8h16v8a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2v-8Zm5 2a1 1 0 1 0 0 2h6a1 1 0 1 0 0-2H9Z" />
    </svg>
);

const StickerBoxButton: ChatBarButtonFactory = ({ isAnyChat, channel }) => {
    if (!isAnyChat) return null;
    if (!channel.isPrivate() && !PermissionStore.can(PermissionsBits.ATTACH_FILES, channel)) return null;

    return (
        <ChatBarButton
            tooltip="Sticker Box"
            onClick={() => openModal(props => <StickerBoxModal {...props} channel={channel} />)}
            buttonProps={{ "aria-haspopup": "dialog" }}
        >
            <StickerBoxIcon />
        </ChatBarButton>
    );
};

const makeSaveItem = (urls: string[]) => (
    <Menu.MenuItem
        id="vc-stickerbox-save"
        key="vc-stickerbox-save"
        label="Save to Sticker Box"
        action={() => saveFromUrls(urls)}
    />
);

const isImageUrl = (url?: string) => !!url && URL.canParse(url) && /\.(png|jpe?g|gif|webp)$/i.test(new URL(url).pathname);

const messageContextMenuPatch: NavContextMenuPatchCallback = (children, props) => {
    const urls = [props?.itemHref, props?.itemSrc].filter(isImageUrl);
    if (!urls.length) return;
    (findGroupChildrenByChildId("copy-link", children) ?? children).push(makeSaveItem(urls));
};

const imageContextMenuPatch: NavContextMenuPatchCallback = (children, props) => {
    if (!props?.src || !URL.canParse(props.src)) return;
    (findGroupChildrenByChildId("copy-native-link", children) ?? children).push(makeSaveItem([props.src]));
};

export default definePlugin({
    name: "StickerBox",
    description: "Keep your own pictures and GIFs in a box next to the chat bar and send them with one click, without Nitro",
    authors: [{ name: "John99101", id: 0n }],
    enabledByDefault: true,

    chatBarButton: {
        icon: StickerBoxIcon,
        render: StickerBoxButton
    },

    contextMenus: {
        "message": messageContextMenuPatch,
        "image-context": imageContextMenuPatch
    }
});
