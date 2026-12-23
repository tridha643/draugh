import type { ImageContent } from "../../types";
import { toImage } from "./cardDecode";

export const parseImageContent = (content: string): ImageContent | undefined => toImage(JSON.parse(content));
