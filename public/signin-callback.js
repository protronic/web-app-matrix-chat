// Return page of the sign-in (see signin-callback.html). It exchanges no
// tokens: it hands the parameters of the redirect to the window that opened the
// popup, and only if that window has the same origin as this page.
(function () {
  'use strict';
  var fragment = window.location.hash.replace(/^#/, '');
  var query = window.location.search.replace(/^\?/, '');
  // The app asks for the answer in the fragment; a server may still use the query.
  var params = /(^|&)(code|error)=/.test(fragment) ? fragment : query;

  // Take the code out of the address bar and the history of the popup.
  try {
    window.history.replaceState(null, '', window.location.pathname);
  } catch (e) {
    // The message below matters, not the address.
  }

  var opener = window.opener;
  if (opener && opener !== window) {
    // The fixed target origin makes the browser drop the message for any other opener.
    opener.postMessage({type: 'matrix-chat:signin-callback', params: params}, window.location.origin);
  }
  window.close();
})();
