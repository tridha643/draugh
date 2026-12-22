/** Decodes a card's stored JSON `content` (`GET /v1/cards/:id?raw=1`); throws when it is not JSON. */
import type { ImageContent, XPost } from "../../types";
import { toImage } from "./wireDecode";
import { toXPost } from "./xPostDecode";

export const parseImageContent = (content: string): ImageContent | undefined => toImage(JSON.parse(content));

export const parseXPostContent = (content: string): XPost | undefined => toXPost(JSON.parse(content));
