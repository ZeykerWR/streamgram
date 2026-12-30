import pino from "pino";

export const logger = pino({
  name: "streamgram",
  level: "info",
  redact: {
    paths: ["userToken", "token", "sessionString", "session_string", "accessHash",
      "chatId", "channelId", "messageId", "userId", "phone", "caption"],
    remove: true,
  },
  transport:
    process.env.NODE_ENV !== "production"
      ? { target: "pino-pretty" }
      : undefined,
});
