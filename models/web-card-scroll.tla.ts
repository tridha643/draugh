/**
 * One live iframe in ArtifactCard. A second write can replace a loading document after its bridge
 * reports zero. Preview changes cancel the pending restore. A load and its scroll reply are one
 * step here. The two offsets stand for the top and a point that fits in every revision.
 */
let preview = false;
let loading = true;
let top = 0;
let pending = 0;
let lastLiveScroll = 0;

export const scroll = () => {
  if (loading) return;
  top = 1;
  if (!preview) lastLiveScroll = 1;
};

export const revise = () => {
  if (!preview && pending === 0) pending = top;
  if (preview) {
    top = 0;
    pending = 0;
  }
  preview = false;
  loading = true;
};

export const openPreview = () => {
  preview = true;
  loading = true;
  lastLiveScroll = 0;
  pending = 0;
  top = 0;
};

export const earlyScrollReport = () => {
  if (loading) top = 0;
};

export const loaded = () => {
  if (!loading) return;
  top = pending;
  pending = 0;
  loading = false;
};

export const liveScrollSurvivesWrites = () => loading || preview || top === lastLiveScroll;
export const previewNeverRestores = () => !preview || pending === 0;
