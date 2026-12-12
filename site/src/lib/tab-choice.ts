export const tabChoiceKey = (syncKey: string): string => `acidcat-tabs:${syncKey}`;

export const rememberTabPosition = (group: HTMLElement): (() => void) => {
  const top = group.getBoundingClientRect().top;
  return () => {
    const displacement = group.getBoundingClientRect().top - top;
    if (displacement !== 0) window.scrollBy({ top: displacement, behavior: "instant" });
  };
};
