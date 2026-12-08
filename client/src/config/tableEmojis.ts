import { emojis, tableEmojis as extraEmojis } from "../../../shared/hubSocial.json";

const { pause, ...extras } = extraEmojis;
export const tableEmojis = { pause, ...emojis, ...extras };
