import { mount } from 'svelte';
import App from './App.svelte';
import { cleanupLegacyCache } from './lib/store/legacyCleanup';

const target = document.getElementById('app');

if (!target) {
  throw new Error('마운트 대상(#app)을 찾을 수 없습니다.');
}

const app = mount(App, { target });

// 구버전이 남긴 고아 캐시를 한 번만 정리한다. 실패해도 화면에는 영향이 없다.
cleanupLegacyCache().catch((error) => console.warn('legacy cache cleanup failed:', error));

export default app;