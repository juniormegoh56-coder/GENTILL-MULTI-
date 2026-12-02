/**
 * WhatsApp View Once Handler
 * Baileys Bot
 */

async function handleViewOnce(sock, msg) {
    if (!msg.message || msg.key.fromMe) return;

    const message = msg.message;

    const isViewOnce =
        message.viewOnceMessage ||
        message.viewOnceMessageV2 ||
        message.viewOnceMessageV2Extension;

    if (!isViewOnce) return;

    await sock.sendMessage(msg.key.remoteJid, {
        text: "View Once message detected. Please resend this media as a normal attachment if you want the bot to save it."
    });
}

module.exports = { handleViewOnce };
