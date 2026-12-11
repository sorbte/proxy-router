/**
 * 复古悬浮滚动条：滚动容器照常滚动，但隐藏原生滚动条，用一条不占宽、
 * 悬停 / 滚动时才出现的浮层滑块显示位置。popup 与 options 共用同一套实现，
 * 保证两个页面的滚动条手感一致。
 */

const THUMB_MIN_HEIGHT = 28;
const FADE_DELAY = 900;
const LEAVE_DELAY = 250;

/**
 * @param {HTMLElement} scroller 滚动容器（overflow-y: auto / scroll）
 * @param {HTMLElement} host 定位宿主：滑块挂在这里，不会随内容滚动
 * @returns {{update: () => void, show: () => void, destroy: () => void}}
 */
export function attachOverlayScrollbar(scroller, host) {
  const rail = document.createElement('div');
  rail.className = 'overlay-scroll';
  rail.hidden = true;
  const thumb = document.createElement('div');
  thumb.className = 'overlay-scroll__thumb';
  rail.append(thumb);

  host.classList.add('scroll-host');
  host.append(rail);

  let hideTimer = null;

  function update() {
    const overflow = scroller.scrollHeight - scroller.clientHeight;
    if (overflow <= 2 || scroller.clientHeight === 0) {
      rail.hidden = true;
      rail.classList.remove('is-visible');
      return;
    }
    rail.hidden = false;
    const track = rail.clientHeight;
    if (!track) {
      rail.hidden = true;
      return;
    }
    const thumbHeight = Math.min(
      track,
      Math.max(THUMB_MIN_HEIGHT, Math.round((scroller.clientHeight / scroller.scrollHeight) * track)),
    );
    const maxTop = Math.max(0, track - thumbHeight);
    const ratio = overflow > 0 ? scroller.scrollTop / overflow : 0;
    thumb.style.height = `${thumbHeight}px`;
    thumb.style.transform = `translateY(${Math.round(maxTop * ratio)}px)`;
  }

  function show() {
    if (rail.hidden) return;
    clearTimeout(hideTimer);
    rail.classList.add('is-visible');
  }

  function hideSoon(delay = FADE_DELAY) {
    clearTimeout(hideTimer);
    hideTimer = setTimeout(() => rail.classList.remove('is-visible'), delay);
  }

  const onScroll = () => {
    update();
    show();
    hideSoon();
  };
  // 滑轨是 12px 浮层，滚轮落在滑轨上时转发给滚动容器，避免“悬停边条不能滚”。
  const onRailWheel = (event) => {
    scroller.scrollTop += event.deltaY;
    event.preventDefault();
    update();
    show();
    hideSoon();
  };
  scroller.addEventListener('scroll', onScroll, { passive: true });
  rail.addEventListener('mouseenter', show);
  rail.addEventListener('mouseleave', () => hideSoon(LEAVE_DELAY));
  rail.addEventListener('wheel', onRailWheel, { passive: false });
  window.addEventListener('resize', update);

  const resizeObserver =
    typeof ResizeObserver !== 'undefined' ? new ResizeObserver(() => update()) : null;
  if (resizeObserver) {
    resizeObserver.observe(scroller);
    resizeObserver.observe(host);
  }
  const mutationObserver =
    typeof MutationObserver !== 'undefined'
      ? new MutationObserver(() => update())
      : null;
  if (mutationObserver) {
    mutationObserver.observe(scroller, {
      subtree: true,
      childList: true,
      characterData: true,
      attributes: true,
    });
  }

  update();

  return {
    update,
    show,
    destroy() {
      clearTimeout(hideTimer);
      window.removeEventListener('resize', update);
      scroller.removeEventListener('scroll', onScroll);
      rail.removeEventListener('wheel', onRailWheel);
      resizeObserver?.disconnect();
      mutationObserver?.disconnect();
      rail.remove();
    },
  };
}
