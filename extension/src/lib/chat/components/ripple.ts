/**
 * 아이콘 버튼용 원형 ripple(Svelte 액션). 누른 지점에서 퍼지는 원이 버튼의 둥근 모양 안에서만 보이도록
 * 버튼에 `position: relative; overflow: hidden`이 있어야 한다. 키보드로 누르면(Enter/Space) 가운데에서 퍼진다.
 * 움직임 줄이기 설정(`prefers-reduced-motion`)이면 아무것도 하지 않는다. 색은 버튼의 글자색(currentColor)을 쓴다.
 */
export function ripple(node: HTMLElement): { destroy(): void } {
  function spawn(clientX: number | null, clientY: number | null): void {
    if (typeof window === "undefined" || window.matchMedia?.("(prefers-reduced-motion: reduce)").matches) return;
    const rect = node.getBoundingClientRect();
    const x = clientX === null ? rect.width / 2 : clientX - rect.left;
    const y = clientY === null ? rect.height / 2 : clientY - rect.top;
    // 누른 지점에서 가장 먼 모서리까지 덮는 지름
    const radius = Math.hypot(Math.max(x, rect.width - x), Math.max(y, rect.height - y));
    const wave = document.createElement("span");
    wave.setAttribute("aria-hidden", "true");
    Object.assign(wave.style, {
      position: "absolute",
      left: `${x - radius}px`,
      top: `${y - radius}px`,
      width: `${radius * 2}px`,
      height: `${radius * 2}px`,
      borderRadius: "50%",
      background: "currentColor",
      pointerEvents: "none",
    });
    node.appendChild(wave);
    const animation = wave.animate(
      [
        { transform: "scale(0)", opacity: 0.24 },
        { transform: "scale(1)", opacity: 0 },
      ],
      { duration: 480, easing: "cubic-bezier(0.2, 0, 0, 1)" }
    );
    animation.onfinish = () => wave.remove();
    animation.oncancel = () => wave.remove();
  }

  const onPointerDown = (e: PointerEvent) => {
    if (e.button === 0) spawn(e.clientX, e.clientY);
  };
  // 마우스·터치는 pointerdown에서 이미 처리했으므로, 포인터 없이 발생한 click(detail 0 = 키보드)만 가운데에서 시작한다.
  const onClick = (e: MouseEvent) => {
    if (e.detail === 0) spawn(null, null);
  };
  node.addEventListener("pointerdown", onPointerDown);
  node.addEventListener("click", onClick);
  return {
    destroy() {
      node.removeEventListener("pointerdown", onPointerDown);
      node.removeEventListener("click", onClick);
    },
  };
}
