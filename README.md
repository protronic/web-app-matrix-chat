# Chat für OpenCloud

OpenCloud-Web-Extension (App-Id `matrix-chat`), die einen Matrix-Chat in OpenCloud einbindet. Die
Benutzer melden sich mit ihrem OpenCloud-Konto an, ohne ein Passwort einzugeben.

**Stand:** Grundgerüst, Anmeldung, Raumliste, Verlauf, Schreiben, Direktnachrichten per Namenssuche
und Chat-Tab für Projekt-Spaces. Dateien und Benachrichtigungen folgen in späteren Phasen, siehe
[Grenzen](#grenzen).

- Homeserver, Element Web und der Keycloak-Client kommen aus
  [protronic/opencloud-compose](https://github.com/protronic/opencloud-compose) (Verzeichnis
  `matrix/`). Dort wird die Extension auch gebaut und ausgerollt, siehe
  [Einbau in opencloud-compose](#einbau-in-opencloud-compose).
- Plan und Entscheidungen: `matrix/PLAN.md` in opencloud-compose (Branch `feat/matrix-tuwunel`)
  und [protronic/opencloud-compose#29](https://github.com/protronic/opencloud-compose/issues/29).

## Funktionsumfang

- **Menüeintrag „Chat“** im App-Menü von OpenCloud für angemeldete Benutzer. Die Ansicht liegt
  unter `/matrix-chat`, der gewählte Raum steht in der Adresse (`/matrix-chat/<Raum-Id>`), sodass
  Neuladen und „Zurück“ ihn behalten.
- **Tab „Chat“ für Projekt-Spaces** in der Seitenleiste von OpenCloud: Er erscheint für eine
  einzelne ausgewählte Ressource in einem Projekt-Space (Space, Ordner oder Datei), nicht in
  persönlichen Spaces und nicht bei Freigaben. Er zeigt den Raum des Space mit Verlauf und
  Schreibfeld.
- **Space-Raum über einen Alias:** Die App findet ihn über
  `#oc-space-<UUID des Space>:<Servername>`. Die UUID ist der Teil der Space-Id nach dem `$`.
- **Zustände des Tabs:** nicht angemeldet (mit „Anmelden“), Homeserver nicht erreichbar, kein Raum
  vorhanden, eingeladen, Mitglied und kein Zugang.
- **Chat einrichten:** Wer im Space „Kann verwalten“ hat, legt den Raum mit „Chat einrichten“ an:
  mit dem Namen des Space, ohne Verschlüsselung und so, dass neue Mitglieder den bisherigen Verlauf
  sehen. Die App lädt alle Mitglieder des Space ein (Benutzer und Mitglieder aufgelöster Gruppen).
  Andere Benutzer sehen den Hinweis, dass ein Verwalter den Chat einrichten kann.
- **Rechte im Space-Raum:** „Kann verwalten“ wird Moderator (Stufe 50). Moderatoren können
  Mitglieder entfernen, den Raum umbenennen und weitere Moderatoren setzen. Einladen kann jedes
  Mitglied; schreiben können alle, auch Benutzer mit „Kann ansehen“.
- **Abgleich beim Öffnen des Tabs:** Fehlende Mitglieder des Space werden eingeladen. Ist der
  angemeldete Benutzer Moderator, entfernt die App außerdem Mitglieder, die nicht mehr zum Space
  gehören, setzt die Moderatoren und übernimmt einen geänderten Namen des Space. Schlägt das Lesen
  der Mitglieder aus OpenCloud fehl, ändert die App nichts. Ein eingeladenes Mitglied tritt beim
  Öffnen des Tabs ohne Nachfrage bei.
- **Abgleich ohne eigenen Dienst:** Alles geschieht in der App mit den Rechten des angemeldeten
  Benutzers. Sie liest die Space-Mitglieder über
  `GET /graph/v1beta1/drives/<Space-Id>/root/permissions`, löst Gruppen über
  `GET /graph/v1.0/groups/<id>?$expand=members` auf und liest Benutzer über
  `GET /graph/v1.0/users/<id>`. Die Matrix-Adresse bildet sie wie bei „Neue Unterhaltung“ aus dem
  Benutzernamen; einen Benutzernamen ohne gültigen lokalen Teil lässt sie aus. „Kann verwalten“
  erkennt sie an der festen Rollen-Id `312c0871-5ef7-4b3a-85b6-0e4074c64049` (opencloud v9.3.0,
  `services/graph/pkg/unifiedrole/roles.go`). Das ersetzt den Abgleichsdienst aus Schritt 2 von
  `matrix/PLAN.md` in protronic/opencloud-compose.
- **Anmeldung per Popup ohne Passwortabfrage:** Ein Klick auf „Anmelden“ öffnet ein kleines
  Fenster zum Homeserver. Mit der bestehenden Keycloak-Sitzung von OpenCloud schließt es sich ohne
  Eingabe. Die Kopfzeile zeigt danach das Matrix-Konto (`@<benutzername>:<servername>`) und
  „Abmelden“.
- **Raumliste** mit Name, letzter Nachricht, Zeit und Ungelesen-Zähler, neueste Aktivität zuerst.
  Räume ohne eigenen Namen werden sprachneutral nach ihren beigetretenen oder eingeladenen
  Mitgliedern benannt; ohne solche Mitglieder erscheint „Raum ohne Namen“.
- **Einladungen** über der Raumliste, mit „Annehmen“ und „Ablehnen“. Nach dem Annehmen laden sie
  den vorhandenen Verlauf automatisch nach, soweit die erste Seite noch nicht gefüllt ist.
- **Neue Unterhaltung** über der Raumliste und im Leerzustand: Die Namenssuche verwendet denselben
  Benutzerverzeichnis-Dienst wie der Teilen-Dialog. Ausgewählt werden kann nur ein Treffer; eine
  vorhandene Direktnachricht wird wiederverwendet, sonst legt die App eine an und öffnet sie. Der
  Raumname ist der Name aus dem Mitglieds-Ereignis oder, solange die andere Person nur eingeladen
  ist, ihr Profil-Anzeigename; ohne beides gilt der lokale Teil der Matrix-Adresse. Hat diese den
  Chat noch nicht geöffnet, erklärt ein dezenter Hinweis, wann die Nachrichten dort erscheinen.
- **Verlauf** des gewählten Raums mit Tagestrennern, Nachladen älterer Nachrichten und
  Gelesen-Markierung. Beim Öffnen füllt die App eine unvollständige erste Seite automatisch auf,
  bis sie voll ist oder der Anfang erreicht ist; der Knopf lädt alles Weitere. Bearbeitete
  Nachrichten zeigen ihren aktuellen Text mit dem Hinweis „bearbeitet“.
- **Schreiben** von Textnachrichten: Enter sendet, Umschalt+Enter beginnt eine neue Zeile. Die
  Nachricht erscheint sofort; schlägt das Senden fehl, lässt sie sich erneut senden oder verwerfen.
- **Verweis auf Element Web**, wenn dessen Adresse konfiguriert ist: „Element öffnen“ allgemein
  und „In Element öffnen“ je Raum (`<elementWebUrl>/#/room/<Raum-Id>`), jeweils in einem neuen Tab.
- **Zustände** mit verständlichem Hinweis: nicht konfiguriert, nicht angemeldet, lädt, Homeserver
  nicht erreichbar (mit „Erneut versuchen“), keine Räume.
- Oberfläche deutsch und englisch, mit der Tastatur bedienbar, mit den Komponenten und Farben von
  OpenCloud (helles und dunkles Thema).

## Voraussetzungen

- OpenCloud 9.3 (Web 9.0.0).
- Tuwunel 2.1.1 als Matrix-Homeserver mit eingebautem OIDC-Server (neue Matrix-Anmeldung,
  MSC2965) und Keycloak als Identity Provider, wie in `matrix/tuwunel.yml` von opencloud-compose.
- Optional Element Web als vollständiger Client in einem eigenen Tab.
- Der Homeserver muss in der CSP von OpenCloud unter `connect-src` stehen, und der Hostname von
  OpenCloud in `TUWUNEL_AUTHENTICATION__OIDC__APPROVED_REDIRECT_HOSTS`, siehe
  [Einbau in opencloud-compose](#einbau-in-opencloud-compose).

## Konfiguration

Die App liest ihre Einstellungen aus `config` ihres Eintrags in `apps.yaml` von OpenCloud:

```yaml
matrix-chat:
  config:
    # Pflicht: Adresse des Matrix-Homeservers
    homeserverUrl: https://matrix.example.org
    # Optional: Adresse von Element Web für die Links „Element öffnen“
    elementWebUrl: https://chat.example.org
```

| Schlüssel       | Pflicht | Bedeutung                                                                                             |
| --------------- | ------- | ----------------------------------------------------------------------------------------------------- |
| `homeserverUrl` | ja      | Basisadresse des Homeservers. Von dort lädt die App die Endpunkte der Anmeldung (`auth_metadata`).    |
| `elementWebUrl` | nein    | Basisadresse von Element Web. Ohne sie zeigt die App keine Links nach Element.                         |

Regeln für beide Adressen (`src/config.ts`):

- Vollständige Adresse mit `https://`. `http://` gilt nur für `localhost`, `127.0.0.1` und `[::1]`
  (Entwicklung).
- Ohne Benutzername, Passwort, Query und Fragment. Ein Port und ein Pfad sind erlaubt, ein
  Schrägstrich am Ende wird entfernt.

Verhalten bei fehlender oder ungültiger Konfiguration:

- `homeserverUrl` fehlt oder ist leer: Die Ansicht zeigt „Der Chat ist noch nicht eingerichtet.“
  mit dem Hinweis, dass ein Administrator `homeserverUrl` eintragen muss. Kein Fehler, keine
  Anfrage an einen Server.
- `homeserverUrl` ist ungültig: derselbe Hinweis mit den Regeln für die Adresse.
- `elementWebUrl` fehlt oder ist ungültig: Der Chat funktioniert, nur die Links nach Element
  fehlen. Eine ungültige Adresse wird nicht gemeldet.

In die Konfiguration gehören keine Zugangsdaten: Die App braucht weder ein Client-Secret noch ein
Token, sie registriert sich am Homeserver selbst als öffentlicher Client.

## Anmeldung

Die App meldet sich am OIDC-Server des Homeservers an: Authorization Code mit PKCE (S256). Die
Endpunkte kommen aus `GET <homeserverUrl>/_matrix/client/v1/auth_metadata`; als Client registriert
sich die App dort selbst (ohne Secret).

- **Popup statt iframe:** Die Abschlussseite der Anmeldung von Tuwunel
  (`/_tuwunel/oidc/_complete`) sendet `frame-ancestors 'none'` und `X-Frame-Options: DENY`. Sie
  lässt sich in keinem Frame anzeigen, auch nicht unsichtbar; eine stille Anmeldung im iframe gibt
  es deshalb nicht. Das Popup öffnet sich nur durch den Klick auf „Anmelden“ und schließt sich
  nach der Rückkehr selbst.
- **Redirect-URI:** eine statische Seite der App,
  `https://<OpenCloud-Host>/assets/apps/matrix-chat/signin-callback.html`
  (`public/signin-callback.html`). Sie tauscht keine Token: Sie reicht die Antwort des Homeservers
  an das öffnende Fenster desselben Ursprungs weiter und schließt sich. Die App prüft `state` und
  tauscht den Code selbst gegen die Token.
- **Wo die Token liegen:** im `localStorage` des OpenCloud-Ursprungs unter dem Schlüssel
  `matrix-chat:session` (Zugriffs- und Refresh-Token, Matrix-Konto, Geräte-ID, Besitzer). Der
  Grund: Ohne stille Anmeldung müsste sonst nach jedem Neuladen und in jedem Tab wieder ein Popup
  aufgehen. Mit `localStorage` bleibt die Sitzung über das Neuladen erhalten, und alle Tabs teilen
  sie. Die Token stehen nie in Adressen, Protokollausgaben oder Fehlermeldungen, und das
  Matrix-SDK bekommt sie nicht: Sie werden je Anfrage als `Authorization`-Header eingesetzt.
  Unter `matrix-chat:client` merkt sich die App außerdem ihre Client-Registrierung (kein
  Geheimnis).
- **Erneuerung:** Ein abgelaufenes Zugriffstoken erneuert die App mit dem Refresh-Token; mehrere
  Tabs stimmen sich dabei ab. Lehnt der Homeserver ab, zeigt die App wieder „Anmelden“.
- **Benutzerwechsel und Abmeldung:** Die Sitzung gehört zum angemeldeten OpenCloud-Benutzer und
  zum konfigurierten Homeserver. Meldet sich der Benutzer in OpenCloud ab, meldet sich ein anderer
  an oder ändert sich `homeserverUrl`, wird die Sitzung gelöscht und am Homeserver widerrufen
  (das Gerät verschwindet dort). Das geschieht auf jeder Seite von OpenCloud, nicht nur im Chat.
  „Abmelden“ in der Kopfzeile des Chats beendet nur die Sitzung am Homeserver, nicht die von
  OpenCloud.

## Grenzen

- **Keine Verschlüsselung.** Die Räume sind nicht verschlüsselt, der Server lehnt Verschlüsselung
  ab; die App enthält keinen Krypto-Code und kein WASM. Verschlüsselte Nachrichten erscheinen nur
  als Hinweis.
- **Keine Threads, Anrufe und Einstellungen.** Dafür verweist die App auf Element Web.
- **Direktnachrichten mit einer Person.** „Neue Unterhaltung“ legt genau eine Direktnachricht
  an oder öffnet eine vorhandene. Weitere Räume außerhalb der Space-Räume entstehen nur in Element
  Web. Die App zeigt Räume, in denen der Benutzer Mitglied ist, und Einladungen.
- **Matrix-Adresse aus dem OpenCloud-Benutzernamen.** Für einen Treffer verwendet die App
  `onPremisesSamAccountName` und bildet `@<kleingeschriebener Benutzername>:<Servername>`, wobei der
  Servername aus der eigenen Matrix-Adresse kommt. Tuwunel v2.1.1 schreibt den Namen bei der
  Anmeldung klein und validiert ihn strikt (`src/api/client/session/sso.rs`). Benutzernamen mit
  Zeichen außerhalb `a-z0-9._=-/+` (nach dem Kleinschreiben) werden nicht eingeladen; stattdessen
  zeigt die Suche einen Hinweis und der Treffer bleibt sichtbar. Der Homeserver prüft bei der
  Einladung nicht, ob es den Benutzer gibt.
- **Suche mit den Regeln des Teilen-Dialogs.** Die Mindestlänge kommt aus der Capability
  `files_sharing.search_min_length`, anderenfalls gelten 3 Zeichen. Anführungszeichen im
  Suchbegriff werden entfernt, damit die Graph-Suchanfrage wohlgeformt bleibt.
- **Keine Dateien im Chat:** weder hochladen noch anhängen noch teilen. Bilder, Dateien, Audio,
  Video, Standorte, Sticker und Umfragen erscheinen als einzeiliger Hinweis („wird hier nicht
  angezeigt“).
- **Keine Benachrichtigungen** außerhalb der Ansicht; den Ungelesen-Zähler gibt es nur in der
  Raumliste.
- **Keine Räume für Freigaben oder persönliche Spaces.**
- **Verlassen des Space:** Wer den Space verlässt, bleibt im Raum, bis ein Moderator den Tab
  öffnet.
- **Ersteller des Space-Raums:** Im Raumformat 12 hat er die höchste Stufe; andere können ihn nicht
  entfernen.
- **Deaktivierter oder gelöschter Space:** Der Raum bleibt bestehen.
- **Neue Mitglieder des Space:** Sie kommen erst in den Raum, wenn ein anderes Mitglied den Tab
  öffnet; bis dahin sehen sie „kein Zugang“.
- **Nachrichten nur als Text.** HTML aus Nachrichten wird nicht übernommen; erkannte Links sind
  anklickbar. Geschrieben wird nur reiner Text.
- **Popup-Blocker:** Blockiert der Browser das Anmeldefenster, bittet die App darum, Pop-ups für
  die Seite zu erlauben. Wird das Fenster geschlossen oder dauert die Anmeldung länger als fünf
  Minuten, bricht sie mit einem Hinweis ab.
- Verweigert der Browser `localStorage`, gilt die Sitzung nur bis zum Neuladen der Seite.

Dateien und Benachrichtigungen sind für spätere Phasen geplant (`matrix/PLAN.md`).

## Entwicklung

Voraussetzungen: Node 24 und pnpm 11.9.0 (`packageManager` in `package.json`), wie im Build von
opencloud-compose. Abhängigkeiten stehen mit exakter Version in `package.json` und
`pnpm-lock.yaml`.

| Befehl                               | Wirkung                                                                            |
| ------------------------------------ | ---------------------------------------------------------------------------------- |
| `pnpm install`                       | Abhängigkeiten installieren (im CI `pnpm install --frozen-lockfile`)               |
| `pnpm run check`                     | Build nach `dist/web`, Typprüfung und Unit-Tests                                   |
| `pnpm run build`                     | nur der Build, mit Selbstprüfung (`scripts/check-build.mjs`)                       |
| `pnpm run check:types`               | nur die Typprüfung (`vue-tsc`)                                                     |
| `pnpm run test`                      | nur die Unit-Tests (Vitest, `tests/unit/`)                                         |
| `pnpm run test:harness`              | Browser-Test im Harness (Playwright)                                               |
| `pnpm run harness`                   | Harness-Seite zum Ansehen starten (`http://127.0.0.1:5325/`)                       |
| `pnpm run dev`                       | Build im Beobachtungsmodus                                                         |

Der Build prüft sich selbst: kein WASM, kein Krypto-Code, matrix-js-sdk (45.3.0) nur im eigenen
Chunk `sdk-*.mjs`, der erst beim Öffnen des Chats geladen wird.

### Browser-Test und Harness

Der Browser-Test lädt kein Chromium herunter (kein `playwright install`); die Umgebungsvariable
`HARNESS_CHROMIUM` nennt das Programm:

```sh
HARNESS_CHROMIUM=/usr/bin/chromium pnpm run test:harness
```

Der Test startet die Harness-Seite selbst (Port 5325). Ergebnisse von Fehlläufen liegen in
`tests/harness/results/`.

Der Harness (`tests/harness/`) zeigt die Ansichten ohne OpenCloud:

- `runtime.ts` bildet die Laufzeitumgebung nach: Übersetzungen, Design-System mit den Farben des
  Themes, Router mit der Route im Fragment.
- Optionen in der Query der Seite: `lang`, `theme=dark`, `homeserverUrl`, `elementWebUrl`, `user`,
  `searchMinLength`.
- `tests/mocks/homeserver.ts` ist ein nachgebildeter Homeserver: der OIDC-Server von Tuwunel
  (Registrierung, Anmeldung, Token, Widerruf), `/sync` und die Endpunkte des Chats. Die
  Unit-Tests verwenden ihn als `fetch`, die Browser-Tests beantworten damit die Anfragen der Seite
  und des Popups.
- `tests/mocks/userDirectory.ts` bildet die Graph-Benutzersuche ab. Die Fixture `directory`
  beantwortet damit Anfragen an `/graph/v1.0/users` am Harness-Ursprung; `runtime.ts` stellt der
  Ansicht dieselbe Suche wie OpenCloud über `fetch` bereit.
- Gemeinsame Regeln aller Browser-Tests (`fixtures.ts`): keine Anfragen an fremde Server, keine
  Fehler in der Konsole.

Im CI und im Harness gibt es weder Homeserver noch Keycloak noch OpenCloud. Was sich nur dort
zeigt, steht unter [Am Demo-Stack zu prüfen](#am-demo-stack-zu-prüfen).

Den Aufbau des Quelltexts beschreibt `CLAUDE.md`.

## Einbau in opencloud-compose

Gebaut und ausgerollt wird die Extension in
[protronic/opencloud-compose](https://github.com/protronic/opencloud-compose). Dort ist nötig:

1. **Submodul** `web-app-submodules/web-app-matrix-chat` (dieses Repository).
2. **Build-Liste:** in `web-app-submodules/build-web-extensions.sh` unter
   `STANDALONE_PNPM_SUBMODULES` der Eintrag

   ```
   "matrix-chat|web-app-matrix-chat|dist/web"
   ```

   Der Zielordner muss `matrix-chat` heißen: Er ist die App-Id, der Schlüssel in `apps.yaml` und
   Teil der Redirect-URI.
3. **`OC_WEB_APPS`** in `.env` um `matrix-chat` ergänzen.
4. **Konfiguration der App** in `config/opencloud/apps.yaml`, mit den Adressen, unter denen der
   Browser Homeserver und Element Web erreicht (mit Port, falls nicht 443):

   ```yaml
   matrix-chat:
     config:
       homeserverUrl: https://matrix.example.org
       elementWebUrl: https://chat.example.org
   ```

   In opencloud-compose sind das `MATRIX_DOMAIN` und `MATRIX_CHAT_DOMAIN`. Der bisherige Eintrag
   „Chat“ unter `external-sites` (`config/opencloud/apps.matrix-demo.yaml`) öffnet Element Web in
   einem neuen Tab; ob er neben dem Menüeintrag der Extension bleibt, ist dort zu entscheiden.
5. **Freigabe der Redirect-URI:** den Hostnamen von OpenCloud (`OC_DOMAIN`, ohne Port: Tuwunel
   vergleicht nur den Hostnamen) in `TUWUNEL_AUTHENTICATION__OIDC__APPROVED_REDIRECT_HOSTS`
   (`matrix/tuwunel.yml`) aufnehmen, zusätzlich zum Host von Element Web. Sonst zeigt Tuwunel im
   Popup seine Freigabeseite. Die Redirect-URI der App ist genau

   ```
   https://<OpenCloud-Host>/assets/apps/matrix-chat/signin-callback.html
   ```

6. **CSP** (`config/opencloud/csp.yaml`): Der Homeserver steht bereits unter `connect-src`. Mehr
   braucht die App nach dem Stand des Codes nicht: Skripte, Styles und Icons kommen von OpenCloud
   selbst, Anfragen gehen nur an den Homeserver, das Popup ist ein eigenes Fenster und kein
   Frame. Das ist am Demo-Stack zu prüfen (keine CSP-Meldung in der Konsole).

## Am Demo-Stack zu prüfen

Folgendes zeigt sich nur mit OpenCloud, Tuwunel und Keycloak und ist von einem Menschen am
Demo-Stack von opencloud-compose zu prüfen:

**Einbau und Konfiguration**

- [ ] Der Menüeintrag „Chat“ erscheint im App-Menü von OpenCloud 9.3 und öffnet die Ansicht unter
      `/matrix-chat`; mit deutscher Oberfläche sind die Texte deutsch.
- [ ] Ohne `config` in `apps.yaml` erscheint der Hinweis „Der Chat ist noch nicht eingerichtet.“,
      mit `config` die Anmeldung.
- [ ] Die Seite `https://<OpenCloud-Host>/assets/apps/matrix-chat/signin-callback.html` ist
      abrufbar (die Adresse ist aus dem Quelltext des Extension-SDK abgeleitet).
- [ ] Die Konsole des Browsers zeigt keine CSP- und keine CORS-Meldung, auch nicht bei Anfragen
      mit `Authorization`-Header an den Homeserver; die Icons des Design-Systems werden geladen.

**Anmeldung**

- [ ] Ein Klick auf „Anmelden“ öffnet das Popup, es schließt sich ohne Eingabe und ohne
      Freigabeseite, die App zeigt die Räume von `@<benutzername>:<servername>`.
- [ ] Die Registrierung des Clients gelingt (sie schlägt fehl, falls in Tuwunel die erlaubten
      Redirect-Hosts der Registrierung eingeschränkt sind oder ein Registrierungs-Token verlangt
      wird).
- [ ] Tuwunel sendet CORS-Header für die Aufrufe aus dem OpenCloud-Ursprung (Registrierung, Token,
      Widerruf, `whoami`).
- [ ] Weder Keycloak noch Tuwunel senden `Cross-Origin-Opener-Policy`; sonst verliert das Popup
      die Verbindung zum öffnenden Fenster.
- [ ] Nach dem Abmelden in OpenCloud und der Anmeldung als anderer Benutzer zeigt die App nicht
      die Räume des vorigen Benutzers; das Gerät des vorigen Benutzers ist am Homeserver
      verschwunden.
- [ ] Läuft das Zugriffstoken im Betrieb ab, erneuert die App es, ohne dass der Benutzer etwas
      merkt.
- [ ] Wird die Sitzung in Element Web entfernt, kehrt die App zu „Anmelden“ zurück.

**Chat**

- [ ] Raumnamen, Verlauf, Nachladen älterer Nachrichten und Senden funktionieren am echten
      Tuwunel 2.1.1.
- [ ] Eine Nachricht aus der App kommt in Element Web an und umgekehrt; Ungelesen-Zähler und
      Gelesen-Markierung stimmen, auch nach dem Lesen in der jeweils anderen App.
- [ ] Einladungen lassen sich annehmen und ablehnen.
- [ ] Raumwahl, „Zurück“ und Neuladen funktionieren unter `/matrix-chat/<Raum-Id>`.
- [ ] „In Element öffnen“ führt in Element Web zum richtigen Raum.
- [ ] `lynn` beginnt eine neue Unterhaltung mit `dennis` und schreibt; `dennis` nimmt die Einladung
      an und sieht die Nachricht sofort, ohne „Ältere Nachrichten laden“ zu klicken.
- [ ] Die Unterhaltung mit einem eingeladenen Gegenüber, das ein Konto hat, trägt dessen
      Anzeigenamen in der Raumliste und im Titel, auch nach dem Neuladen der Seite.
- [ ] Die Raumliste enthält in der deutschen Oberfläche keine englischen Raumnamen; Räume ohne
      eigene Namen verwenden ihre Mitglieder oder „Raum ohne Namen“, auch nach dem Neuladen. Der
      Hinweis auf ein Gegenüber ohne Konto bleibt ebenfalls erhalten.

**Direktnachrichten**

- [ ] Die Suche liefert dieselben Treffer wie der Teilen-Dialog.
- [ ] Eine Direktnachricht an eine Person mit Konto und an eine ohne Konto funktioniert; die Person
      ohne Konto sieht die Einladung nach ihrer ersten Anmeldung.
- [ ] Eine zweite „Neue Unterhaltung“ mit derselben Person öffnet den vorhandenen Raum.
- [ ] Element Web zeigt den Raum als Direktnachricht.
- [ ] Bei Benutzernamen mit Großbuchstaben oder Sonderzeichen stimmt die gebildete Matrix-Adresse
      mit dem Konto überein, das Tuwunel bei der Anmeldung anlegt.

**Space-Räume**

- [ ] Tab und Zustände erscheinen in einem Projekt-Space, auch bei ausgewähltem Ordner und Datei;
      im persönlichen Space erscheint kein Tab.
- [ ] Raum anlegen als Verwalter; Mitglieder mit „Kann bearbeiten“ und „Kann ansehen“ sowie ein
      Mitglied aus einer Gruppe kommen in den Raum.
- [ ] Ein neues Mitglied des Space kommt nach dem Öffnen des Tabs durch ein anderes Mitglied in den
      Raum.
- [ ] Ein entferntes Mitglied ist nach dem Öffnen des Tabs durch einen Verwalter nicht mehr im Raum.
- [ ] Element Web zeigt den Raum unter demselben Alias.
- [ ] Die Konsole zeigt keine CSP-Meldung.

**Aussehen**

- [ ] Helles und dunkles Thema von OpenCloud.
- [ ] Schmale Fenster (unter 48rem): Umschaltung zwischen Raumliste und Unterhaltung.
- [ ] Wortlaut der Hinweistexte, deutsch und englisch.
