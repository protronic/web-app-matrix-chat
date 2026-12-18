import './harness.css';
import '@opencloud-eu/design-system/dist/design-system.css';
import SpaceChatPanel from '../../src/components/SpaceChatPanel.vue';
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

const options = readHarnessOptions(window.location.search);
if (options.panel) document.querySelector('#host')?.classList.add('harness-space-panel-host');
mountInRuntime(options.panel ? SpaceChatPanel : ChatView, options, '#host');
