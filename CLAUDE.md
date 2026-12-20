# Hinweise für Claude

## Projekt
OpenCloud-Web-Extension „Chat“ (App-Id `matrix-chat`): ein Matrix-Chat als Teil von OpenCloud.
Die Benutzer melden sich mit ihrem OpenCloud-Konto an (Keycloak, über den OIDC-Server des
Homeservers Tuwunel). Der Chat soll Spaces und Dateien kennen und die Dialoge von OpenCloud nutzen.

Plan und Entscheidungen stehen in protronic/opencloud-compose: `matrix/PLAN.md` auf dem Branch
`feat/matrix-tuwunel` und Issue protronic/opencloud-compose#29. Dieses Repository setzt die
Extension um (dort „Step 1“ bis „Step 4“). Der Abgleich der Raum-Mitglieder mit den Spaces
geschieht in der App im Tab „Chat“ der Seitenleiste (Issue #12); einen eigenen Dienst gibt es nicht.

Stand: „Step 3“ (Dateien im Chat, Issue #13) ist in der App umgesetzt (Verweise, Karten, „Im Chat
teilen“ und Anhängen im Schreibfeld). „Step 4“ (Benachrichtigungen und Abschluss) ist vollständig
umgesetzt (Issues #23–#26: Abgleich im Hintergrund ohne SDK, Kopfleiste mit Symbol und Zähler,
Browser-Benachrichtigungen sowie Abschluss mit Lizenzdatei, Release-Zip und README). Die Abnahme am
Demo-Stack ist erfolgt (Issue #27, geschlossen). Issue #35 (Antworten von KI-Agenten: Markdown,
Laufzustand und Abbrechen) ist in der App umgesetzt.

## Rahmen
- Zielplattform: OpenCloud 9.3 (Web 9.0.0, `web-pkg` und Extension-SDK 9.0.0; Quelle:
  `services/web/Makefile` in opencloud-eu/opencloud, Tag `v9.3.0`). Bei einer neuen Zielversion
  dort nachschlagen, nicht raten.
- Homeserver: Tuwunel 2.1.1 mit eingebautem OIDC-Server (neue Matrix-Anmeldung, MSC2965).
  Die Adresse des Homeservers kommt aus der Konfiguration der App, nie fest im Code.
- Geräte: Ein Browser verwendet je OpenCloud-Benutzer und Homeserver immer dieselbe
  Matrix-Geräte-Id. Die Id unter `matrix-chat:devices` wird nie zusammen mit der Sitzung gelöscht.
- Kein iframe und keine stille Anmeldung im iframe **für die Anmeldung am Homeserver**: Die
  Abschlussseite der Anmeldung (`/_tuwunel/oidc/_complete`) darf nicht in einem Frame angezeigt
  werden. Angemeldet wird über ein Popup. Diese Regel betrifft nicht die Dateiauswahl von OpenCloud.
- Dateiauswahl: `FilePickerModal` bettet die Dateien-App von OpenCloud selbst in einem iframe
  desselben Ursprungs ein (`?embed=true&embed-target=file`, Wahl per `postMessage`). Das ist durch
  `frame-src 'self'` erlaubt; die iframe-Regel oben gilt nur für die Anmeldung am Homeserver.
- Räume sind nicht verschlüsselt, der Server lehnt Verschlüsselung ab. Kein Krypto-Code und
  kein WASM dafür in der App.
- Dateien werden ausschließlich als Verweise geteilt, nie hochgeladen: kein Aufruf der
  Medien-Endpunkte zum Senden und kein Laden des Dateiinhalts. Rechte und Freigaben bleiben in
  OpenCloud, die App ändert keine Freigaben.
- Dateikarten öffnen nur Adressen des eigenen OpenCloud, neu aufgebaut aus seiner Basisadresse und
  der geprüften Id. Inhalte aus Nachrichten sind nicht vertrauenswürdig.
- Element Web bleibt der vollständige Client in einem eigenen Tab. Die Extension baut Element
  nicht nach; für Threads, Anrufe und Einstellungen verweist sie dorthin.
- Alles wird mit der App ausgeliefert, nichts von fremden Servern (CSP). In der CSP von OpenCloud
  steht der Homeserver nur unter `connect-src`: Bilder und Avatare mit dem Zugriffstoken laden
  und als `blob:` anzeigen.
- Zugriffstoken nie in Adressen, Protokollausgaben oder Fehlermeldungen.
- Abhängigkeiten mit exakter Version, pnpm mit `pnpm-lock.yaml`. Node 24 und pnpm 11.9.0 wie im
  Build von opencloud-compose.
- Nachrichtenformatierung nur aus `body` (Markdown) über den Tokenizer von `marked`, nie dessen
  HTML-Ausgabe; im Zweifel bleibt Text unformatiert. Reaktionen sendet die App nur als 🛑 zum
  Abbrechen einer Agenten-Antwort.
- Reine Logik (Anmeldung, Zustände, Formatierung) ohne Vue schreiben und mit Unit-Tests abdecken.
- Code und Kommentare englisch, Oberflächentexte deutsch und englisch.

## Befehle
- Abhängigkeiten: `pnpm install` (Lockfile `pnpm-lock.yaml` mitpflegen; im CI
  `pnpm install --frozen-lockfile`)
- Build (nach `dist/web`), Typprüfung und Unit-Tests: `pnpm run check`
  (einzeln: `pnpm run build`, `pnpm run check:types`, `pnpm run test`). Der Build prüft sich mit
  `scripts/check-build.mjs` selbst: kein WASM, kein Krypto-Code, matrix-js-sdk nur im eigenen,
  dynamisch geladenen Chunk `sdk-*.mjs`. Der Einstiegs-Graph verweist nicht darauf, muss aber die
  Marken `headerIndicator`, `lazy_load_members` und `/_matrix/client/v3/sync` enthalten (Kopfleiste
  und Abgleich im Hintergrund statisch geladen). Außerdem prüft er die Lizenzdatei
  `dist/web/THIRD-PARTY-LICENSES.txt` auf Vollständigkeit und Konsistenz.
- Release-Zip: `pnpm run release:zip` (Build und `node scripts/release-zip.mjs`); Ausgabe, Prüfung
  und Aufbau stehen unter „Build und Skripte“.
- Browser-Test im Harness: `pnpm run test:harness` (Playwright, Chromium aus `HARNESS_CHROMIUM`,
  kein `playwright install`). Der Test startet die Harness-Seite selbst (`pnpm run harness`,
  Port 5325); Ergebnisse von Fehlläufen liegen in `tests/harness/results/`.

## Build und Skripte
- `third-party-licenses.ts` (Repo-Wurzel) ist in `vite.config.ts` als Vite-Plugin eingehängt. In
  `generateBundle` ermittelt es aus den Modul-Ids der Chunks unter `node_modules/` die tatsächlich
  gebündelten npm-Pakete; die nächstgelegene `package.json` liefert `name` und `version`. Es schreibt
  `dist/web/THIRD-PARTY-LICENSES.txt`: Der Kopf enthält die maschinenlesbare Liste
  „Bundled packages (N):“ mit `- name@version`, dann folgen je Paket `Package`, `Version`,
  `License`, `Source` und den Lizenztext.
  Fehlender Lizenztext bricht den Build ab, fehlendes Feld `license` ergibt `NOASSERTION`. Reine
  Logik ohne Vite, Unit-Test `tests/unit/third-party-licenses.spec.ts`. Das Krypto-Paket erscheint
  nicht, weil es nicht gebündelt wird.
- `scripts/check-build.mjs` prüft zusätzlich die Lizenzdatei: vorhanden und nicht leer, Eintrag
  `Package: matrix-js-sdk` mit der Version aus `package.json` und Text der Apache License 2.0,
  jeder Eintrag mit Version, Lizenz, Quelle und nicht leerem Text; die Liste „Bundled packages“
  muss mit den Einträgen übereinstimmen.
- `scripts/release-zip.mjs`: `pnpm run release:zip` (= `pnpm run build && node scripts/release-zip.mjs`)
  schreibt ohne das Systemprogramm `zip` das Archiv
  `dist/matrix-chat-<version>.zip` mit genau einem obersten Ordner `matrix-chat/`, der den
  vollständigen Inhalt von `dist/web` enthält (`manifest.json`, Einstiegsdatei,
  `signin-callback.html`, `THIRD-PARTY-LICENSES.txt`, Chunks). Es liest das Inhaltsverzeichnis
  wieder ein und prüft es, gibt Pfad, Größe und SHA-256 aus und legt kein Release an.
- `scripts/zip.mjs`: reiner Zip-Schreiber/-Leser mit `node:zlib`, nur ZIP32; Unit-Test
  `tests/unit/release-zip.spec.ts`.

## Aufbau
- `src/index.ts`: App-Definition (Menüeintrag, Route `/:roomId?`, der gewählte Raum steht in der
  Adresse) und `pickFile(options?: {spaceId?: string})` für die Dateiauswahl. Diese Funktion öffnet
  `FilePickerModal` aus `@opencloud-eu/web-pkg` per `dispatchModal` und löst mit der gewählten
  Ressource oder mit `null` bei Abbruch/Schließen auf. Nur `src/index.ts` importiert
  `FilePickerModal`; `pickFile` wird als Prop an `ChatView.vue` und `SpaceChatPanel.vue` gereicht.
  Dort wandelt `pickAttachment` die Ressource in eine geprüfte Referenz um; die gebundene Funktion
  geht über `RoomConversation.vue` an `MessageComposer.vue`, ohne Prop gibt es keinen Knopf.
  `src/app.ts`: App-Id und Namen, `src/views/ChatView.vue`: die Ansicht mit Sitzung, Zuständen und
  Schalter „Benachrichtigungen im Browser“ (nur bei `notifications`, Standard aus, Erlaubnis im
  Klick); ihre Auswahl startet im persönlichen Space. Texte englisch im Code (`$gettext`,
  `$ngettext`), deutsch in `l10n/translations.json`; ein Unit-Test erfasst `$gettext`/`$ngettext`
  in allen verwendeten Schreibweisen und prüft, dass keine Übersetzung fehlt und deutsche
  Pluralformen als Array mit zwei Einträgen vorliegen.
- `src/index.ts` registriert außerdem die Erweiterung `customComponent` mit Id
  `app.matrix-chat.headerIndicator` an `app.runtime.header.right`. `createHeaderUnread` verbindet
  Sitzung, Abgleich im Hintergrund und Hub; `onNews` reicht die Neuigkeiten durch.
  `createBrowserNotifier` wird einmal je Browser-Tab verdrahtet. Die optionalen Props `unread` und
  `notifier` gehen an `ChatView.vue`, `SpaceChatPanel.vue` und `ShareToChat.vue`.
  `openRoom(roomId)` am Notifier markiert den geöffneten Raum, bis die zurückgegebene Funktion ihn
  wieder freigibt.
- `src/components/`: Raumliste mit Einladungen, Unterhaltung, Verlauf, Nachricht,
  `MessageComposer.vue` (Eingabefeld), Zustandshinweis, `NewConversation.vue` (Namenssuche für
  eine neue Direktnachricht) und `FileCard.vue` (Dateikarte im Verlauf mit permanentem Link und
  OpenCloud-Nachschlag). Sie verwenden die global registrierten Komponenten des Design-Systems
  (`oc-button`, `oc-list`, `oc-textarea`, `oc-text-input`, `oc-spinner`, `oc-icon`, `oc-avatar`, …)
  und `router-link`; nichts davon wird importiert (weder Design-System noch vue-router gehören ins
  Bundle, vue-router teilt OpenCloud nicht mit Extensions). Farben nur über `--oc-role-*`.
  Nachrichten nur über Text-Interpolation beziehungsweise bei `formatted` über den Knotenbaum aus
  `src/ui/markdown.ts` in `MarkdownContent.vue`; kein `v-html`, kein `innerHTML`, `formatted_body`
  wird nie gelesen.
- `src/components/MarkdownContent.vue`: rendert den Knotenbaum aus `src/ui/markdown.ts` über
  Vue-Elemente.
- `src/components/MessageItem.vue`: zeigt bei Agenten-Antworten den Stream-Hinweis und den
  Modellnamen in kleiner Schrift; nur bei `Timeline.canReact` erscheint der Knopf
  „Antwort abbrechen“.
- `src/components/HeaderChatIndicator.vue`: Kopfleisten-Symbol mit Zähler und Klick zum Öffnen der
  Ansicht beziehungsweise – wenn keine Einladung offen ist – des einzigen Raums mit Ungelesenem.
- `src/components/MessageComposer.vue`: Knopf „Datei aus OpenCloud anhängen“ und Liste der
  ausgewählten Dateien über dem Feld (Name, Entfernen). Die Auswahl ist mehrfach nutzbar, dieselbe
  Datei kommt nicht doppelt in die Liste, und gesendet wird auch ohne Text.
- `src/components/SpaceChatPanel.vue`: der Tab „Chat“ der Seitenleiste (Erweiterung `sidebarPanel`
  an `global.files.sidebar` in `src/index.ts`). `src/ui/spacePanel.ts` entscheidet, für welche
  Auswahl er erscheint; `src/composables/useChatSession.ts` teilt Sitzung und Anmeldung zwischen
  Ansicht und Tab. `pickFile` kommt als Prop an, die Auswahl startet im aktuellen Space.
  Im schmalen Tab steht das Eingabefeld in voller Breite über einer eigenen Zeile mit den Knöpfen
  für Anhang und Senden. `src/composables/usePanelHeight.ts` misst die sichtbare Höhe des nächsten
  scrollenden Vorfahren und setzt sie nur am eigenen Panel; `src/ui/panelHeight.ts` berechnet
  Padding und Offset ohne Vue. Ohne scrollenden Vorfahren bleibt `height: 100%` der Fallback.
  Kopf und Schreibfeld bleiben stehen, nur der Verlauf scrollt.
- `src/components/ShareToChat.vue`: Inhalt des Dialogs „Im Chat teilen“, vom Host per
  `dispatchModal` geöffnet und lazy geladen. Die Erweiterung `action` in `src/index.ts` registriert
  ihn an `global.files.context-actions` und `global.files.batch-actions`.
- `src/composables/useLiveUnread.ts`: meldet den laufenden Client von Ansicht, Tab und Dialog über
  `unread` als Live-Quelle; dann ruht der Abgleich im Hintergrund.
  `src/composables/useChatSession.ts` kennt `onSessionChange` für Sitzungsänderungen im selben Tab.
- `src/ui/`: Logik der Oberfläche ohne Vue: `links.ts` (Linkerkennung), `format.ts` (Zeit, Datum),
  `element.ts` (Adressen nach Element Web), `messageText.ts` (Hinweis je Nachrichtenart, Vorschau),
  `markdown.ts` (`parseMarkdown`: reine Funktion ohne Vue, eigener Knotenbaum nur aus dem
  Tokenizer/Lexer von `marked`, nie dessen HTML-Ausgabe; `MARKDOWN_MAX_LENGTH` = 20.000 und
  `MARKDOWN_MAX_DEPTH` = 8, darüber oder bei Fehler Rückfall auf reinen Text; Links nur
  `http`/`https` wie in `links.ts`, Bilder als Link ohne Laden; `markdownLinks` liefert die Ziele
  für Dateikarten), `streamStatus.ts` (`streamHint`, `isResponding`: „antwortet …“ bei
  `pending`/`streaming`, nach fünf Minuten ohne Bearbeitung nicht mehr; „wartet auf Freigabe“,
  „abgebrochen“, „Fehler“), `userSearch.ts` (verzögerte Benutzersuche und Graph-Adapter),
  `headerLabel.ts` (Zählertext der Kopfleiste, über 99 `99+`), `panelHeight.ts` (verfügbare Höhe
  des Space-Tabs aus Container, Padding und Offset).
  `src/composables/useStore.ts` verbindet den Speicher aus `src/matrix/` mit Vue.
- `src/space/`: Logik des Space-Raums ohne Vue: `alias.ts` (Alias aus der Space-Id), `members.ts`
  (Mitglieder des Space aus den Berechtigungen, Gruppen aufgelöst), `graphDirectory.ts`
  (Graph-Aufrufe über ein injiziertes `GraphGet`), `reconcile.ts` (Abgleich als Funktion aus Soll
  und Ist), `spaceChat.ts` (Ablauf des Tabs: Zustände, Anlegen, Beitritt, Abgleich).
- `src/auth/`: Anmeldung am Homeserver ohne Vue: `oidc.ts` (Aufrufe am OIDC-Server), `pkce.ts`,
  `popup.ts` (Antwort des Popups), `login.ts` (Ablauf), `deviceId.ts` (Geräte-Id je `ownerId` und
  Homeserver unter `matrix-chat:devices`, bei der Anmeldung wiederverwendet; übersteht Abmelden,
  ungültige Id wird ersetzt), `session.ts` (Sitzung im `localStorage`, Bindung an den
  OpenCloud-Benutzer, Erneuerung, Widerruf), `browser.ts` (Zugriff auf den Browser).
- `src/files/`: Reine Logik der Dateireferenzen ohne Vue und ohne SDK: `reference.ts` (Feld
  `io.github.protronic.opencloud.file`, Body, Lesen mit Validierung), `permalink.ts`
  (permanenten Link `<Basisadresse>/f/<Id>` bilden und erkennen, Referenz aus einer Ressource),
  `resourceId.ts` (gemeinsame Id-/Namensprüfung), `cards.ts` (Text und Dateikarten einer
  Nachricht), `lookup.ts` (Ressourcen über Graph nachschlagen, mit Zwischenspeicher), `share.ts`
  (Sichtbarkeit der Aktion, Vorauswahl, Sendeablauf mit Teilerfolg) und `attach.ts` (Typen
  `PickFile` und `PickAttachment`, Liste der Anhänge und Sendeablauf, mit Unit-Tests). Beim
  Anhängen wird je Datei eine Nachricht über `sendFileReference` in Listenreihenfolge gesendet, der
  Text steht an der ersten. Ein Fehlschlag bricht die Liste nicht ab; die fehlgeschlagene Nachricht
  bleibt im Verlauf („Nicht gesendet“, „Erneut senden“, „Verwerfen“). Geöffnete Adressen werden
  stets aus der eigenen Basisadresse und der geprüften Id neu aufgebaut, niemals aus einer
  Nachricht übernommen.
- `src/matrix/`: Matrix-Client ohne Vue. `client.ts` startet matrix-js-sdk (`startChatClient`),
  hält den Zustand aktuell und bietet `sendFileReference` sowie `cancelResponse(messageId)`;
  `Message.file` trägt die geprüfte Referenz. `Message.formatted`, `Message.stream` (`status`,
  `updatedAt`) und `Message.model` beschreiben formatierten Text und Agenten-Antworten;
  `Timeline.canReact` gibt an, ob das Power-Level für `m.reaction` ausreicht.
  `startChatClient` meldet über `onNotification` neue Live-Nachrichten und Einladungen
  nach der ersten fertigen Synchronisation; `NotificationCandidate` in `types.ts` beschreibt die
  SDK-freie Datenform. Gezählt ist, was `getPushActionsForEvent(...).notify` meldet. Ausgenommen
  sind Nachladen, lokale Echos, Spaces, Bearbeitungen und beim Start offene Einladungen. Für den
  Space-Tab kennt er Alias-Auflösung, das Anlegen des Space-Raums, eine Momentaufnahme (Mitglieder,
  Stufen, Name) sowie Funktionen zum Einladen und Entfernen, Setzen
  der Stufen und Umbenennen. `types.ts` beschreibt ihn (Räume, Einladungen, Verlauf), `store.ts`
  ist der beobachtbare Speicher. `messages.ts` bildet Ereignisse auf Nachrichtenarten ab und liest
  bei MindRoom `io.mindroom.stream_status` (maßgeblich ist die letzte Bearbeitung) sowie
  `io.mindroom.ai_run.model.display_name`; bei Stream-Status entfällt der Hinweis `edited`.
  Eigene MindRoom-Ereignisse und -Zustände (`io.mindroom.*`) werden ignoriert. `media.ts` lädt
  Medien mit Token als `blob:`, `direct.ts` bildet Direktnachrichten-Adressen und
  findet vorhandene Räume, `roomName.ts` verknüpft Mitgliedsnamen sprachneutral. Ältere
  Nachrichten lädt `client.ts` mit `paginateEventTimeline`, nicht mit `scrollback`: Nur so
  gelangen die Mitglieds-Ereignisse aus `/messages` in den Zustand, aus dem die Absendernamen
  der älteren Nachrichten stammen. Thread-Nachrichten erscheinen ohne `threadSupport` als
  gewöhnliche Nachrichten im Verlauf; `markRead` setzt auch die Thread-Zähler zurück (Tuwunel
  liefert sie wegen `unread_thread_notifications` getrennt, das SDK summiert sie) und sendet je
  neuestem Ereignis höchstens eine Leseanfrage, ohne bei wiederholtem Aufruf erneut zu
  aktualisieren. `cancelResponse(messageId)` sendet genau eine 🛑-Reaktion (`m.reaction`,
  `m.annotation`) über `sendReaction` in `sdk.ts`; der Knopf erscheint nur bei `canReact`. Andere
  Reaktionen sendet die App nicht, Reaktionen anderer zeigt sie nicht. Nur `sdk.ts` importiert das
  SDK und wird per `import()` geladen; außerhalb von `src/matrix/` gibt es keine SDK-Objekte. Das
  SDK bekommt nie ein Token:
  `authFetch.ts` setzt es je Anfrage aus der Sitzung ein und erneuert es. `no-crypto.ts` ersetzt
  im Build die Verschlüsselung des SDK (`vite.config.ts`).
- `src/notify/`: Abgleich im Hintergrund ohne Vue und ohne SDK (importiert weder Vue noch
  matrix-js-sdk noch `src/matrix/sdk.ts`/`client.ts`; ein Unit-Test prüft das). `syncCounts.ts`
  (`applySync`: Zähler und Einladungen aus einer `/sync`-Antwort, fehlender `notification_count`
  lässt einen bekannten Zähler unverändert, fehlendes oder ungültiges `next_batch` verwirft die
  Antwort; beigetretene Spaces zählen nicht, Einladungen zählen alle; Neuigkeiten für
  Benachrichtigungen; `summarizeCounts`: `total` und `singleUnreadRoomId` (Direktöffnen nur ohne
  offene Einladungen), `backgroundSync.ts` (`startBackgroundSync`: Long-Polling mit Filter –
  `room.timeline.limit` muss ≥ 1 sein, sonst liefert Tuwunel keine Zähler –,
  höchstens ein offener Aufruf, nach sofortigen Erfolgen mindestens 1 s zwischen Anfrage-Starts,
  wachsender Abstand bei Fehlern, Token über `createAuthorizedFetch`, endgültiger Stopp bei
  `signed-out`), `unreadHub.ts` (`createUnreadHub`: eine Quelle je Browser-Tab; solange eine
  Live-Quelle registriert ist, läuft kein Abgleich im Hintergrund; Live-Registrierungen und ihre
  letzten Meldungen überleben `stop()`/`start()`). `decide.ts` (`candidatesFromNews`: aus den
  Neuigkeiten von `applySync` Anstiege von `notification_count`, die neuesten fremden
  `m.room.message` bis zur Höhe des Anstiegs und neue Einladungen; erste Antwort ohne Auslöser;
  `decideNotification`: eigene/nicht gezählte Ereignisse lösen nichts aus, ebenso wenig Nachrichten
  des im fokussierten, sichtbaren Tab geöffneten Raums; 120 Zeichen reiner Text,
  Dateiverweis/Einladung, `tag`, `silent: true`, kein `requireInteraction`), `preference.ts`
  (Opt-in je Browser unter
  `matrix-chat:browser-notifications`, Standard aus), `browserNotifications.ts` (Erlaubnis und
  Anzeige, Schließen beim Klick, unsicherer Kontext als nicht unterstützt), `dedupe.ts` (Web Locks
  um `matrix-chat:notified`, 50 Einträge für 5 Minuten, ohne Web Locks Best-Effort über denselben
  Eintrag; zusätzlich `tag`) und `notifier.ts` (`createBrowserNotifier`: Hintergrund-Neuigkeiten
  und Live-Kandidaten, Klick mit `window.focus()` und Route, `openRoom(roomId)`). Die Konfiguration
  in `src/config.ts`
  kennt `notifications` (Standard an; aus nur bei `false` als boolescher Wert oder Zeichenkette;
  dann auch kein Schalter und keine Browser-Benachrichtigungen).
  `headerUnread.ts` (`createHeaderUnread`) ist in `src/index.ts` verdrahtet: eine Koordination je
  Browser-Tab verbindet die gespeicherte Sitzung (`readSession`, Vergleich
  `ownerId`/`homeserverUrl`) mit Abgleich im Hintergrund und Hub. Sie reagiert auf
  `storage`-Ereignisse, `sessionChanged()` (gleicher Tab) und `setOwner()`; Token-Erneuerung startet
  den Abgleich nicht
  neu, nach `signed-out` gibt es keinen Neustart mit dem abgelehnten Token. Ohne Sitzung gibt es
  keinen Aufruf am Homeserver, kein Symbol und nie ein Anmeldefenster.
- `public/`: statische Dateien, landen unverändert in `dist/web`. `signin-callback.html` ist die
  Redirect-URI der Anmeldung (`https://<OpenCloud-Host>/assets/apps/matrix-chat/signin-callback.html`);
  sie darf nicht `oidc-callback.html` heißen, Dateien dieses Namens schreibt OpenCloud um.
- `tests/mocks/homeserver.ts`: nachgebildeter Homeserver (OIDC-Server von Tuwunel, `/sync` und die
  Endpunkte des Chats) für Unit-Tests (als `fetch`) und Harness (Fixture `homeserver`); Räume,
  Nachrichten und Einladungen über `addRoom`, `addEvent`, `addInvite`.
  `addEdit(roomId, eventId, newContent, options?)` baut eine Bearbeitung wie MindRoom;
  `reactions(roomId)` listet gesendete Reaktionen. `PUT /send` prüft Mitgliedschaft und
  Power-Level.
  Für Space-Räume kennt er Aliase, Raumversion 12, Stufenprüfung sowie `roomState`/`members`. Mit
  `lazy_load_members` verhält er sich wie Tuwunel 2.1.1: `/sync` liefert im Zustand nur die
  Mitglieder, die im Ausschnitt vorkommen, `/messages` die Mitglieds-Ereignisse der Absender im
  Feld `state` (Option `elementHacks` wie das in offiziellen Images aktive Feature
  `element_hacks`).
  `/sync` liefert `unread_notifications` wie Tuwunel nur bei Timeline-Ereignissen oder
  vorgerücktem Lesezeiger (Felder optional, bei `limit: 0` still), beachtet Timeline-/State-
  Typfilter und meldet Einladungen inkrementell nur neu; `threadUnread` hält die Thread-Zähler bei
  `unread_thread_notifications` getrennt, und `/read_markers` löscht alle Zähler.
  `readElsewhere(roomId, eventId?)` bildet
  das Lesen in einem anderen Client nach, `openSyncs()`/`maxOpenSyncs()` zählen offene
  `/sync`-Aufrufe beziehungsweise deren Höchststand. `/pushrules/` liefert Standard-Push-Regeln;
  `setRoomMuted(roomId, muted?)` setzt vor dem Start eine raumspezifische `dont_notify`-Regel oder
  entfernt sie. `setUnread` bleibt eine Testhilfe, die einen Zähler auch ohne Ereignis meldet.
  `tests/mocks/userDirectory.ts` bildet die Graph-Benutzersuche für Unit-Tests und die
  Harness-Fixture `directory` nach.
- `tests/mocks/spaceDirectory.ts`: nachgebildete Graph-Schnittstelle für Berechtigungen, Gruppen
  und Benutzer für Unit-Tests und Harness.
- `tests/mocks/driveItems.ts`: nachgebildete Graph-Ressourcen für Dateikarten in Unit-Tests und
  Harness.
- `tests/unit/`: Unit-Tests (Vitest, reines Node, `*.spec.ts`); `markdown.spec.ts` und
  `stream-status.spec.ts` prüfen Markdown und Stream-Zustände.
- `tests/harness/`: Seite, die die Ansichten ohne OpenCloud lädt (`runtime.ts` bildet die
  Laufzeitumgebung nach: Übersetzungen, Design-System mit den Farben des Themes aus `themes.ts`,
  Router mit der Route im Fragment; Optionen in der Query: `lang`, `theme=dark`, `homeserverUrl`,
  `elementWebUrl`, `user`, `searchMinLength`, `notifications=false`, `pickFile=<JSON-Array>`), und
  die Browser-Tests (`*.spec.ts`, gemeinsame Regeln in `fixtures.ts`: keine Anfragen an fremde
  Server, keine Fehler in der Konsole). Die Fixture `directory` beantwortet Graph-Suchen am eigenen
  Harness-Ursprung, `files` die DriveItem-Aufrufe der Dateikarten; `runtime.ts` stellt deren
  zwischengespeicherten Lookup für Ansicht und Tab bereit. Die Seite kann auch den Tab, über
  `?panel=share` den Dialog „Im Chat teilen“ und über `?panel=header` eine nachgebildete Kopfleiste
  mit Platzhalter-Route `#/harness-files` zeigen; die Ansicht bleibt über die Route erreichbar.
  Optionen für Tab und Dialog siehe `runtime.ts`. `tests/harness/header.spec.ts` prüft die
  Kopfleiste. `tests/harness/notificationApi.ts` bildet die Notification API per `addInitScript`
  samt Erlaubnis, Fokus und Sichtbarkeit nach; `tests/harness/notifications.spec.ts` prüft die
  Browser-Benachrichtigungen. Für den Tab bildet
  `index.html` den Body der Sidebar aus OpenCloud Web 9.0.0 mit fester Höhe, `overflow: auto`,
  Padding, `.sidebar-panel__body-content` und dem Flex-Wrapper ohne feste Höhe nach.
  `tests/harness/space-layout.spec.ts` prüft daran langen Verlauf, Scrollen und Größenänderungen.
  `tests/harness/threads.spec.ts` prüft Thread-Nachrichten in Ansicht, Space-Tab und Kopfleiste.
  `tests/harness/agent.spec.ts` prüft Markdown, laufende Antworten und das Abbrechen.
  Der Dialog wird in `tests/harness/share.spec.ts` geprüft, Dateikarten in weiteren Browser-Tests in
  `tests/harness/` und das Anhängen in `tests/harness/attach.spec.ts`. Die Query-Option
  `pickFile=<JSON-Array>` bildet die Dateiauswahl nach: Objekte liefern nacheinander Ressourcen,
  `null` bricht ab und `"error"`
  lässt die Auswahl fehlschlagen; die Aufrufe stehen in `window.__harnessPickFileCalls`. Ohne die
  Option gibt es keinen Knopf.

## Einsatz
Gebaut und ausgerollt wird in protronic/opencloud-compose (`web-app-submodules/build-web-extensions.sh`,
Ausgabe `dist/web`, Zielordner `matrix-chat`). Was dort nötig ist (Submodul, Build-Liste,
`apps.yaml`, CSP, Tuwunel-Variablen), gehört in ein Issue oder einen PR dort; im PR hier
aufschreiben.

## Arbeiten über GitHub (AI Coding Agent: Labels `ai:claude`, `ai:claude-opus`, `ai:mistral` bzw. Kommentar `@…`)
- Antworte in Issues und PRs auf Deutsch.
- Nicht selbst committen oder pushen; gemergt wird nach Review durch einen Menschen.
- Ist eine Anforderung unklar, ändere nichts und formuliere die Rückfragen in deiner
  Zusammenfassung, statt zu raten.
- Im CI gibt es weder Homeserver noch Keycloak noch OpenCloud. Was sich nur dort zeigt, im PR
  unter „Von einem Menschen zu prüfen“ auflisten und nicht als geprüft ausgeben.
- Vor der Zusammenfassung `pnpm run check` und den Browser-Test ausführen und das Ergebnis nennen.
- Keine Änderungen an `.github/`, außer das Issue verlangt es ausdrücklich.
