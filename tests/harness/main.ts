import './harness.css';
import '@opencloud-eu/design-system/dist/design-system.css';
import ShareToChat, {type ShareResult} from '../../src/components/ShareToChat.vue';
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
if (options.panel === 'space') {
  document.querySelector('#full-host')?.setAttribute('hidden', '');
  document.querySelector('#harness-space-sidebar')?.removeAttribute('hidden');
}

/** Makes the host's close callback observable without unmounting the dialog. */
function closeShare(result?: ShareResult) {
  const output = document.querySelector<HTMLOutputElement>('#harness-share-closed');
  if (!output || output.dataset.closed === 'true') return;
  output.dataset.closed = 'true';
  output.dataset.result = result ? JSON.stringify(result) : '';
  output.textContent = result ? JSON.stringify(result) : 'Closed without a result';
  output.hidden = false;
}

const view =
  options.panel === 'space'
    ? SpaceChatPanel
    : options.panel === 'share'
      ? ShareToChat
      : ChatView;
mountInRuntime(view, options, options.panel === 'space' ? '#host' : '#full-host', closeShare);
