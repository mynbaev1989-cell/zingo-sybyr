import Utils from "../../../utils/utils";
import { SendPageStateClass, ToAddrClass } from "../../appstate";
import SendManyJsonType from "./SendManyJSONType";

const SHIELDED_MEMO_ADDR_RE = /^(?:u1|utest1|uregtest1|zs1|ztestsapling|zregtestsapling)/i;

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
    const existingMemo: string = SHIELDED_MEMO_ADDR_RE.test(to.to || "")
      ? (to.memo || "") + (to.memoReplyTo || "")
      : "";
    const shouldTag =
      Boolean(replyToTag) && canCarryReplyToMemo(to) && (!allowReplyToIndex || allowReplyToIndex(index));
    const taggedMemo: string = shouldTag ? `${replyToTag}${existingMemo ? `\n${existingMemo}` : ""}` : existingMemo;
    // Never prepend a Reply-To tag if it would push the memo past 512 UTF-8 bytes
    // and trigger "(1/n)" splitting ahead of sybyr:<name>.
    const memo: string = shouldTag && Utils.utf8ByteLength(taggedMemo) <= 512 ? taggedMemo : existingMemo;
    const amount: number = parseInt((to.amount * 10 ** 8).toFixed(0));

    if (memo === "") {
      return [{ address: to.to, amount, memo: undefined }] as SendManyJsonType[];
    } else if (Utils.utf8ByteLength(memo) <= 512) {
      return [{ address: to.to, amount, memo }] as SendManyJsonType[];
    } else {
      // If the memo is more than 512 bytes, then we split it into multiple transactions.
      // Each memo will be `(xx/yy)memo_part`. The prefix "(xx/yy)" is 7 bytes long, so
      // we'll split the memo into 512-7 = 505 bytes length
      const splits: string[] = Utils.utf16Split(memo, 505);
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
