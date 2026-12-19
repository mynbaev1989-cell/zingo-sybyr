import { SendPageStateClass, ToAddrClass } from "../../appstate";
import SendManyJsonType from "./SendManyJSONType";

const SHIELDED_MEMO_ADDR_RE = /^(?:u1|utest1|uregtest1|zs1|ztestsapling|zregtestsapling)/i;
const MEMO_MAX_BYTES = 512;

// Memo limit is 512 UTF-8 bytes, not UTF-16 units: a 300-char Cyrillic memo is
// 600 bytes and would be rejected by zingolib at send time.
function utf8Len(ch: string): number {
  const cp = ch.codePointAt(0) ?? 0;
  return cp < 0x80 ? 1 : cp < 0x800 ? 2 : cp < 0x10000 ? 3 : 4;
}

const utf8Bytes = (s: string): number => [...s].reduce((n, ch) => n + utf8Len(ch), 0);

function utf8Split(s: string, maxBytes: number): string[] {
  const parts: string[] = [];
  let current = "";
  let bytes = 0;
  for (const ch of s) {
    const n = utf8Len(ch);
    if (bytes + n > maxBytes) {
      parts.push(current);
      current = "";
      bytes = 0;
    }
    current += ch;
    bytes += n;
  }
  if (current) parts.push(current);
  return parts;
}

/**
 * Only shielded outputs whose memo is not a protocol ZNS:* payload may receive
 * the optional sybyr:<name> Reply-To prefix. Transparent (t1/tm) and TEX
 * recipients reject memos at consensus/zingolib level.
 */
export function canCarryReplyToMemo(to: Pick<ToAddrClass, "to" | "memo" | "memoReplyTo">): boolean {
  const existingMemo: string = (to.memo || "") + (to.memoReplyTo || "");
  return SHIELDED_MEMO_ADDR_RE.test(to.to || "") && !existingMemo.startsWith("ZNS:");
}

/**
 * The outputs a list of recipients becomes, in order. One per recipient,
 * except that a memo longer than a note can hold becomes several outputs to
 * the same address.
 */
export function recipientsToSendManyJSON(
  toaddrs: ToAddrClass[],
  replyToTag?: string,
  allowReplyToIndex?: (index: number) => boolean,
): SendManyJsonType[] {
  return toaddrs.flatMap((to: ToAddrClass, index: number) => {
    const existingMemo: string = (to.memo || "") + (to.memoReplyTo || "");
    const shouldTag =
      Boolean(replyToTag) && canCarryReplyToMemo(to) && (!allowReplyToIndex || allowReplyToIndex(index));
    const memo: string = shouldTag ? `${replyToTag}${existingMemo ? `\n${existingMemo}` : ""}` : existingMemo;
    const amount: number = parseInt((to.amount * 10 ** 8).toFixed(0));

    if (memo === "") {
      return [{ address: to.to, amount, memo: undefined }] as SendManyJsonType[];
    } else if (utf8Bytes(memo) <= MEMO_MAX_BYTES) {
      return [{ address: to.to, amount, memo }] as SendManyJsonType[];
    } else {
      // If the memo is more than 512 bytes, then we split it into multiple transactions.
      // Each memo will be `(xx/yy)memo_part`. The prefix "(xx/yy)" is 7 bytes long, so
      // we'll split the memo into 512-7 = 505 bytes length
      const splits: string[] = utf8Split(memo, 505);
      const tos: SendManyJsonType[] = [];

      // The first one contains all the tx value
      tos.push({ address: to.to, amount, memo: `(1/${splits.length})${splits[0]}` });

      for (let i = 1; i < splits.length; i++) {
        tos.push({ address: to.to, amount: 0, memo: `(${i + 1}/${splits.length})${splits[i]}` });
      }

      return tos;
    }
  });
}

function getSendManyJSON(
  sendPageState: SendPageStateClass,
  replyToTag?: string,
  allowReplyToIndex?: (index: number) => boolean,
): SendManyJsonType[] {
  return recipientsToSendManyJSON(sendPageState.toaddrs, replyToTag, allowReplyToIndex);
}

export default getSendManyJSON;
