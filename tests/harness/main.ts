import './harness.css';
import '@opencloud-eu/design-system/dist/design-system.css';
import ChatView from '../../src/views/ChatView.vue';
import {mountInRuntime, readHarnessOptions} from './runtime';

declare global {
  interface Window {
    /** Uncaught errors of the page, checked by the browser test. */
    __harnessErrors: string[];
  }
}

window.__harnessErrors = [];
window.addEventListener('error', (event) => {
  window.__harnessErrors.push(String(event.error ?? event.message));
});
window.addEventListener('unhandledrejection', (event) => {
  window.__harnessErrors.push(String(event.reason));
});

mountInRuntime(ChatView, readHarnessOptions(window.location.search), '#host');
