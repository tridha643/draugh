import type { ImageContent, XPost } from "../../types";
import { toImage } from "./cardDecode";
import { toXPost } from "./xPostDecode";

export const parseImageContent = (content: string): ImageContent | undefined => toImage(JSON.parse(content));

export const parseXPostContent = (content: string): XPost | undefined => toXPost(JSON.parse(content));
