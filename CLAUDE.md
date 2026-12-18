# Hinweise für Claude

## Projekt
OpenCloud-Web-Extension „Chat“ (App-Id `matrix-chat`): ein Matrix-Chat als Teil von OpenCloud.
Die Benutzer melden sich mit ihrem OpenCloud-Konto an (Keycloak, über den OIDC-Server des
Homeservers Tuwunel). Der Chat soll Spaces und Dateien kennen und die Dialoge von OpenCloud nutzen.

Plan und Entscheidungen stehen in protronic/opencloud-compose: `matrix/PLAN.md` auf dem Branch
`feat/matrix-tuwunel` und Issue protronic/opencloud-compose#29. Dieses Repository setzt die
Extension um (dort „Step 1“ bis „Step 4“). Der Abgleich der Raum-Mitglieder mit den Spaces
geschieht in der App im Tab „Chat“ der Seitenleiste (Issue #12); einen eigenen Dienst gibt es nicht.

## Rahmen
- Zielplattform: OpenCloud 9.3 (Web 9.0.0, `web-pkg` und Extension-SDK 9.0.0; Quelle:
  `services/web/Makefile` in opencloud-eu/opencloud, Tag `v9.3.0`). Bei einer neuen Zielversion
  dort nachschlagen, nicht raten.
- Homeserver: Tuwunel 2.1.1 mit eingebautem OIDC-Server (neue Matrix-Anmeldung, MSC2965).
  Die Adresse des Homeservers kommt aus der Konfiguration der App, nie fest im Code.
- Kein iframe und keine stille Anmeldung im iframe: Die Abschlussseite der Anmeldung
  (`/_tuwunel/oidc/_complete`) darf nicht in einem Frame angezeigt werden. Angemeldet wird über
  ein Popup.
- Räume sind nicht verschlüsselt, der Server lehnt Verschlüsselung ab. Kein Krypto-Code und
  kein WASM dafür in der App.
- Element Web bleibt der vollständige Client in einem eigenen Tab. Die Extension baut Element
  nicht nach; für Threads, Anrufe und Einstellungen verweist sie dorthin.
- Alles wird mit der App ausgeliefert, nichts von fremden Servern (CSP). In der CSP von OpenCloud
  steht der Homeserver nur unter `connect-src`: Bilder und Avatare mit dem Zugriffstoken laden
  und als `blob:` anzeigen.
- Zugriffstoken nie in Adressen, Protokollausgaben oder Fehlermeldungen.
- Abhängigkeiten mit exakter Version, pnpm mit `pnpm-lock.yaml`. Node 24 und pnpm 11.9.0 wie im
  Build von opencloud-compose.
- Reine Logik (Anmeldung, Zustände, Formatierung) ohne Vue schreiben und mit Unit-Tests abdecken.
- Code und Kommentare englisch, Oberflächentexte deutsch und englisch.

## Befehle
- Abhängigkeiten: `pnpm install` (Lockfile `pnpm-lock.yaml` mitpflegen; im CI
  `pnpm install --frozen-lockfile`)
- Build (nach `dist/web`), Typprüfung und Unit-Tests: `pnpm run check`
  (einzeln: `pnpm run build`, `pnpm run check:types`, `pnpm run test`). Der Build prüft sich mit
  `scripts/check-build.mjs` selbst: kein WASM, kein Krypto-Code, matrix-js-sdk nur im eigenen,
  dynamisch geladenen Chunk `sdk-*.mjs`.
- Browser-Test im Harness: `pnpm run test:harness` (Playwright, Chromium aus `HARNESS_CHROMIUM`,
  kein `playwright install`). Der Test startet die Harness-Seite selbst (`pnpm run harness`,
  Port 5325); Ergebnisse von Fehlläufen liegen in `tests/harness/results/`.

## Aufbau
- `src/index.ts`: App-Definition (Menüeintrag, Route `/:roomId?`, der gewählte Raum steht in der
  Adresse), `src/app.ts`: App-Id und Namen, `src/views/ChatView.vue`: die Ansicht mit Sitzung und
  Zuständen. Texte englisch im Code (`$gettext`), deutsch in `l10n/translations.json`; ein
  Unit-Test prüft, dass keine Übersetzung fehlt.
- `src/components/`: Raumliste mit Einladungen, Unterhaltung, Verlauf, Nachricht, Eingabefeld,
  Zustandshinweis, `NewConversation.vue` (Namenssuche für eine neue Direktnachricht) und
  `FileCard.vue` (Dateikarte im Verlauf mit permanentem Link und OpenCloud-Nachschlag). Sie
  verwenden die global registrierten Komponenten des Design-Systems (`oc-button`, `oc-list`,
  `oc-textarea`, `oc-text-input`, `oc-spinner`, `oc-icon`, `oc-avatar`, …) und `router-link`;
  nichts davon wird importiert (weder Design-System noch vue-router gehören ins Bundle, vue-router
  teilt OpenCloud nicht mit Extensions). Farben nur über `--oc-role-*`. Nachrichten nur über
  Text-Interpolation, kein `v-html`.
- `src/components/SpaceChatPanel.vue`: der Tab „Chat“ der Seitenleiste (Erweiterung `sidebarPanel`
  an `global.files.sidebar` in `src/index.ts`). `src/ui/spacePanel.ts` entscheidet, für welche
  Auswahl er erscheint; `src/composables/useChatSession.ts` teilt Sitzung und Anmeldung zwischen
  Ansicht und Tab.
- `src/components/ShareToChat.vue`: Inhalt des Dialogs „Im Chat teilen“, vom Host per
  `dispatchModal` geöffnet und lazy geladen. Die Erweiterung `action` in `src/index.ts` registriert
  ihn an `global.files.context-actions` und `global.files.batch-actions`.
- `src/ui/`: Logik der Oberfläche ohne Vue: `links.ts` (Linkerkennung), `format.ts` (Zeit, Datum),
  `element.ts` (Adressen nach Element Web), `messageText.ts` (Hinweis je Nachrichtenart, Vorschau),
  `userSearch.ts` (verzögerte Benutzersuche und Graph-Adapter).
  `src/composables/useStore.ts` verbindet den Speicher aus `src/matrix/` mit Vue.
- `src/space/`: Logik des Space-Raums ohne Vue: `alias.ts` (Alias aus der Space-Id), `members.ts`
  (Mitglieder des Space aus den Berechtigungen, Gruppen aufgelöst), `graphDirectory.ts`
  (Graph-Aufrufe über ein injiziertes `GraphGet`), `reconcile.ts` (Abgleich als Funktion aus Soll
  und Ist), `spaceChat.ts` (Ablauf des Tabs: Zustände, Anlegen, Beitritt, Abgleich).
- `src/auth/`: Anmeldung am Homeserver ohne Vue: `oidc.ts` (Aufrufe am OIDC-Server), `pkce.ts`,
  `popup.ts` (Antwort des Popups), `login.ts` (Ablauf), `session.ts` (Sitzung im `localStorage`,
  Bindung an den OpenCloud-Benutzer, Erneuerung, Widerruf), `browser.ts` (Zugriff auf den Browser).
- `src/files/`: Reine Logik der Dateireferenzen ohne Vue und ohne SDK: `reference.ts` (Feld
  `eu.opencloud.file`, Body, Lesen mit Validierung), `permalink.ts` (permanenten Link
  `<Basisadresse>/f/<Id>` bilden und erkennen, Referenz aus einer Ressource), `resourceId.ts`
  (gemeinsame Id-/Namensprüfung), `cards.ts` (Text und Dateikarten einer Nachricht),
  `lookup.ts` (Ressourcen über Graph nachschlagen, mit Zwischenspeicher) und `share.ts`
  (Sichtbarkeit der Aktion, Vorauswahl, Sendeablauf mit Teilerfolg). Geöffnete Adressen werden
  stets aus der eigenen Basisadresse und der geprüften Id neu aufgebaut, niemals aus einer
  Nachricht übernommen.
- `src/matrix/`: Matrix-Client ohne Vue. `client.ts` startet matrix-js-sdk (`startChatClient`),
  hält den Zustand aktuell und bietet `sendFileReference`; `Message.file` trägt die geprüfte
  Referenz. Für den Space-Tab kennt er Alias-Auflösung, das Anlegen des Space-Raums,
  eine Momentaufnahme (Mitglieder, Stufen, Name) sowie Funktionen zum Einladen und Entfernen, Setzen
  der Stufen und Umbenennen. `types.ts` beschreibt ihn (Räume, Einladungen, Verlauf), `store.ts` ist
  der beobachtbare Speicher, `messages.ts` bildet Ereignisse auf Nachrichtenarten ab, `media.ts`
  lädt Medien mit Token als `blob:`, `direct.ts` bildet Direktnachrichten-Adressen und findet
  vorhandene Räume, `roomName.ts` verknüpft Mitgliedsnamen sprachneutral. Nur `sdk.ts` importiert
  das SDK und wird per `import()` geladen;
  außerhalb von `src/matrix/` gibt es keine SDK-Objekte. Das SDK bekommt nie ein Token: `authFetch.ts`
  setzt es je Anfrage aus der Sitzung ein und erneuert es. `no-crypto.ts` ersetzt im Build die
  Verschlüsselung des SDK (`vite.config.ts`).
- `public/`: statische Dateien, landen unverändert in `dist/web`. `signin-callback.html` ist die
  Redirect-URI der Anmeldung (`https://<OpenCloud-Host>/assets/apps/matrix-chat/signin-callback.html`);
  sie darf nicht `oidc-callback.html` heißen, Dateien dieses Namens schreibt OpenCloud um.
- `tests/mocks/homeserver.ts`: nachgebildeter Homeserver (OIDC-Server von Tuwunel, `/sync` und die
  Endpunkte des Chats) für Unit-Tests (als `fetch`) und Harness (Fixture `homeserver`); Räume,
  Nachrichten und Einladungen über `addRoom`, `addEvent`, `addInvite`. Für Space-Räume kennt er
  Aliase, Raumversion 12, Stufenprüfung sowie `roomState`/`members`.
  `tests/mocks/userDirectory.ts` bildet die Graph-Benutzersuche für Unit-Tests und die Harness-
  Fixture `directory` nach.
- `tests/mocks/spaceDirectory.ts`: nachgebildete Graph-Schnittstelle für Berechtigungen, Gruppen
  und Benutzer für Unit-Tests und Harness.
- `tests/mocks/driveItems.ts`: nachgebildete Graph-Ressourcen für Dateikarten in Unit-Tests und
  Harness.
- `tests/unit/`: Unit-Tests (Vitest, reines Node, `*.spec.ts`).
- `tests/harness/`: Seite, die die Ansichten ohne OpenCloud lädt (`runtime.ts` bildet die
  Laufzeitumgebung nach: Übersetzungen, Design-System mit den Farben des Themes aus `themes.ts`,
  Router mit der Route im Fragment; Optionen in der Query: `lang`, `theme=dark`, `homeserverUrl`,
  `elementWebUrl`, `user`, `searchMinLength`), und die Browser-Tests (`*.spec.ts`, gemeinsame Regeln
  in `fixtures.ts`: keine Anfragen an fremde Server, keine Fehler in der Konsole). Die Fixture
  `directory` beantwortet Graph-Suchen am eigenen Harness-Ursprung, `files` die DriveItem-Aufrufe
  der Dateikarten; `runtime.ts` stellt deren zwischengespeicherten Lookup für Ansicht und Tab
  bereit. Die Seite kann auch den Tab sowie über `?panel=share` den Dialog „Im Chat teilen“ zeigen;
  Optionen für den Tab siehe `runtime.ts`, der Dialog wird in `tests/harness/share.spec.ts` geprüft.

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
