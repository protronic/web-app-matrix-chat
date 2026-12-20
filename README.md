# Chat für OpenCloud

OpenCloud-Web-Extension (App-Id `matrix-chat`), die einen Matrix-Chat in OpenCloud einbindet. Die
Benutzer melden sich mit ihrem OpenCloud-Konto an, ohne ein Passwort einzugeben.

**Stand:** Grundgerüst, Anmeldung, Raumliste, Verlauf, Schreiben, Direktnachrichten per Namenssuche,
Chat-Tab für Projekt-Spaces und Dateiverweise sind umgesetzt. „Schritt 4“ (Benachrichtigungen und
Abschluss) ist ebenfalls umgesetzt: Abgleich im Hintergrund, Symbol mit Zähler in der Kopfleiste,
optionale Browser-Benachrichtigungen, Lizenzdatei und Release-Zip. Die Abnahme am Demo-Stack ist
erfolgt (Issue #27).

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
- **Symbol „Chat“ in der Kopfleiste:** Bei angemeldetem Benutzer, gültiger Konfiguration,
  aktivierter Option `notifications` und vorhandener Chat-Sitzung erscheint es rechts in der
  Kopfleiste, auch außerhalb der Chat-Ansicht. Der Zähler summiert `notification_count` der
  beigetretenen Räume (Spaces ausgenommen) und alle offenen Einladungen und zeigt über 99 „99+“;
  bei einem Zählerstand von null erscheint keine Zahl. Ein Klick öffnet die Ansicht; bei genau
  einem Raum mit Ungelesenem und keinen offenen Einladungen öffnet er diesen Raum direkt. Ohne
  Chat-Sitzung erscheinen weder Symbol noch Anmeldefenster.
- **Abgleich im Hintergrund ohne SDK:** Die App hält Zähler und Einladungen über `/sync` aktuell
  und liefert Neuigkeiten für Browser-Benachrichtigungen. Der Abgleich im Hintergrund ruht,
  solange die Chat-Ansicht, der Space-Tab oder der Dialog „Im Chat teilen“ geöffnet ist; danach
  läuft er wieder. Je Tab ist höchstens ein `/sync`-Aufruf offen. Ohne Sitzung findet kein Aufruf
  am Homeserver statt.
- **Browser-Benachrichtigungen (opt-in):** Der Schalter „Benachrichtigungen im Browser“ in der
  Ansicht „Chat“ ist standardmäßig aus. Die Einstellung gilt je Browser und liegt unter
  `matrix-chat:browser-notifications` im `localStorage`; wirksam ist sie nur mit erteilter
  Browser-Erlaubnis, die das Einschalten im Klick anfragt. Verweigerung und fehlende Unterstützung
  erklärt die Ansicht. Neue fremde Nachrichten, die der Homeserver als Benachrichtigung zählt, und
  neue Einladungen lösen Benachrichtigungen aus; eigene Nachrichten und der im Vordergrund
  geöffnete Raum bleiben ausgenommen. Titel ist der Raum, der Text
  „<Absender>: <Anfang des Textes>“ (höchstens 120 Zeichen, reiner Text), bei Dateiverweisen
  „Datei: <Name>“ und bei Ordnerverweisen „Ordner: <Name>“; Einladungen haben einen eigenen Text.
  Die Benachrichtigungen sind stumm. Doppelte Anzeigen in zwei Tabs sollen `tag`, Web Locks und
  ein kurzer `localStorage`-Eintrag verhindern; ohne Web Locks ist dies nur ein Best-Effort-Abgleich.
  Ein Klick holt das Fenster nach vorn und öffnet den Raum, bei Einladungen die Ansicht ohne Raum.
- **Tab „Chat“ für Projekt-Spaces** in der Seitenleiste von OpenCloud: Er erscheint für eine
  einzelne ausgewählte Ressource in einem Projekt-Space (Space, Ordner oder Datei), nicht in
  persönlichen Spaces und nicht bei Freigaben. Er zeigt den Raum des Space mit Verlauf und
  Schreibfeld. Der Tab misst die sichtbare Höhe des scrollenden Sidebar-Containers einschließlich
  Padding und eigenem Offset. So bleiben Kopf und Schreibfeld sichtbar und nur der Verlauf scrollt;
  ohne einen solchen Container dient `height: 100%` als Fallback.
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
- **Assistenten im Space-Raum (optional):** Ist das unter `assistantUser` konfigurierte
  OpenCloud-Konto direkt oder über eine Gruppe Mitglied des Space, werden fehlende Konten aus
  `assistantMatrixIds` über „Chat einrichten“ und den Abgleich eingeladen und nicht wieder
  entfernt. Sie erhalten nie die Moderatoren-Stufe; hat ein Assistent Stufe 50 oder höher, setzt
  der Abgleich sie auf 0 zurück, sofern der angemeldete Benutzer sie ändern darf. Ist das
  Assistenten-Konto kein Space-Mitglied mehr, entfernt der Abgleich eines Moderators die
  Assistenten wie andere Nichtmitglieder. Die vom Assistenten-Konto abgeleitete Matrix-ID wird
  niemals eingeladen. Schlägt eine einzelne Einladung fehl, läuft der übrige Abgleich weiter und
  der vorhandene Hinweis auf einen unvollständigen Abgleich erscheint.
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
- **Markdown und Agenten-Antworten:** Formatierte Textnachrichten (`m.text`, `m.notice` mit
  `format: org.matrix.custom.html`) werden aus dem Markdown in `body` dargestellt, bei Bearbeitungen
  aus dem neuen `body`; unterstützt werden unter anderem Hervorhebungen, Code, Listen, Zitate,
  Tabellen und Links. `formatted_body` wird nie gelesen, HTML im Markdown bleibt sichtbarer Text.
  Aufgabenlisten zeigen Kästchen und Text in einer Zeile, bei Umbruch mit hängendem Einzug.
  Laufende Antworten zeigen Status und den Modellnamen in kleiner Schrift. „Antwort abbrechen“
  erscheint nur bei ausreichender Berechtigung und sendet genau eine 🛑-Reaktion; bei Stream-Status
  entfällt der Hinweis „bearbeitet“. Ohne `format` bleibt alles reiner Text. Auch die Vorschau
  formatierter Nachrichten in der Raumliste zeigt reinen Text ohne Markdown-Zeichen; dasselbe gilt
  für Kopfleiste und Browser-Benachrichtigungen. Geschrieben wird nur reiner Text.
- **Schreiben** von Textnachrichten: Enter sendet, Umschalt+Enter beginnt eine neue Zeile. Die
  Nachricht erscheint sofort; schlägt das Senden fehl, lässt sie sich erneut senden oder verwerfen.
- **„Im Chat teilen“** für Dateien und Ordner, auch für eine Mehrfachauswahl: Der Dialog lässt einen
  Raum auswählen und einen optionalen Text eingeben. In einem Projekt-Space ist der vorhandene Raum
  des Space vorausgewählt. Pro Ressource entsteht eine Nachricht in Auswahlreihenfolge, der Text
  steht an der ersten Nachricht.
- **Dateien im Schreibfeld anhängen:** Der Knopf „Datei aus OpenCloud anhängen“ öffnet die
  Dateiauswahl von OpenCloud. Ausgewählte Dateien erscheinen als Liste über dem Feld, mit Name und
  Möglichkeit zum Entfernen. Die Auswahl lässt sich mehrfach öffnen; dieselbe Datei kommt nicht
  doppelt in die Liste. Gesendet wird auch ohne Text: Je Datei entsteht eine Nachricht in
  Listenreihenfolge, der Text steht an der ersten Nachricht. Ein Fehlschlag hält die übrigen
  Dateien nicht auf; die fehlgeschlagene Nachricht lässt sich wie bisher erneut senden oder
  verwerfen. In der Ansicht „Chat“ startet die Auswahl im persönlichen Space, im Tab der
  Seitenleiste im aktuellen Space.
- **Dateikarten und Vorschau:** Im Verlauf zeigt eine Karte die Datei oder den Ordner mit einem
  permanenten Link nach OpenCloud. Die App schlägt Name und Art über
  `GET /graph/v1.0/drives/<Drive-Id>/items/<Id>` nach; ohne Zugriff zeigt sie einen Hinweis. In der
  Raumliste nennt die Vorschau den in der Nachricht gespeicherten Dateinamen.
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
- Für Assistenten in Space-Räumen: MindRoom mit den unter `assistantMatrixIds` eingetragenen
  Matrix-Konten. MindRoom muss über `accept_invites` Einladungen der jeweiligen einladenden
  Benutzer zulassen; diese Konfiguration gehört nicht zur App.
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
    # Optional: Benachrichtigungsfunktionen (Standard: an); false schaltet Abgleich im
    # Hintergrund, Symbol, Schalter und Browser-Benachrichtigungen ab
    notifications: true
    # Optional: Assistenten im Chat-Tab von Projekt-Spaces; beide Einträge sind nötig
    assistantUser: kiext
    assistantMatrixIds:
      - "@mindroom_claude:matrix.example.org"
      - "@mindroom_mistral:matrix.example.org"
```

| Schlüssel             | Pflicht | Bedeutung                                                                                  |
| --------------------- | ------- | ------------------------------------------------------------------------------------------ |
| `homeserverUrl`       | ja      | Basisadresse des Homeservers. Von dort lädt die App die Endpunkte der Anmeldung (`auth_metadata`). |
| `elementWebUrl`       | nein    | Basisadresse von Element Web. Ohne sie zeigt die App keine Links nach Element.              |
| `notifications`       | nein    | Abgleich im Hintergrund, Symbol, Schalter und Browser-Benachrichtigungen (Standard: an).   |
| `assistantUser`       | nein    | OpenCloud-Benutzername des Assistenten-Kontos, Vergleich ohne Groß-/Kleinschreibung.       |
| `assistantMatrixIds`  | nein    | Vollständige Matrix-IDs der Assistenten; eine Liste mit höchstens 10 eindeutigen IDs.       |

`notifications: false` (boolesch oder als Zeichenkette) schaltet den Abgleich im Hintergrund, das
Symbol in der Kopfleiste, den Schalter und alle Browser-Benachrichtigungen ab.

Die Assistenten-Funktion ist nur aktiv, wenn **beide** Einträge gültig sind. `assistantUser` muss
ein nicht leerer Text sein; `assistantMatrixIds` eine nicht leere Liste mit höchstens 10 vollständigen,
eindeutigen Matrix-IDs. Fehlt ein Eintrag oder ist einer ungültig, arbeitet der Chat wie ohne
diese Funktion; die übrige Konfiguration bleibt davon unberührt. Nur der Vergleich von
`assistantUser` ignoriert Groß-/Kleinschreibung; Matrix-IDs bleiben case-sensitiv.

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
- `assistantUser` oder `assistantMatrixIds` fehlt oder ist ungültig: Nur die Assistenten-Funktion
  ist aus; die übrige Konfiguration bleibt wirksam. Bei einem gültig konfigurierten
  `assistantUser` wird die davon abgeleitete Matrix-ID trotzdem nie eingeladen.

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
- **Gerät:** Die App speichert die Geräte-ID je Browser, OpenCloud-Benutzer und Homeserver unter
  `matrix-chat:devices` und verwendet sie bei der nächsten Anmeldung wieder. Sie bleibt beim Löschen
  der Sitzung (etwa durch „Abmelden“) erhalten und ist ein Bezeichner, kein Geheimnis. In privaten
  Fenstern oder nach dem Löschen der Browserdaten entsteht weiterhin ein neues Gerät. Geräte mit dem
  Namen „OpenCloud Chat“ gehören zum Chat in OpenCloud. Element Web zeigt sie als nicht verifiziert,
  weil die Erweiterung keine Verschlüsselung hat; verifizieren lassen sie sich nicht. Verwaiste
  Geräte entfernt man in Element Web unter „Einstellungen → Sitzungen“.
- **Erneuerung:** Ein abgelaufenes Zugriffstoken erneuert die App mit dem Refresh-Token; mehrere
  Tabs stimmen sich dabei ab. Lehnt der Homeserver ab, zeigt die App wieder „Anmelden“.
- **Benutzerwechsel und Abmeldung:** Die Sitzung gehört zum angemeldeten OpenCloud-Benutzer und
  zum konfigurierten Homeserver. Meldet sich der Benutzer in OpenCloud ab, meldet sich ein anderer
  an oder ändert sich `homeserverUrl`, wird die Sitzung gelöscht und am Homeserver widerrufen
  (das Gerät verschwindet dort). Das geschieht auf jeder Seite von OpenCloud, nicht nur im Chat.
  „Abmelden“ in der Kopfzeile des Chats beendet nur die Sitzung am Homeserver und entfernt dort das
  Gerät, nicht die Sitzung von OpenCloud.

## Grenzen

- **Keine Verschlüsselung.** Die Räume sind nicht verschlüsselt, der Server lehnt Verschlüsselung
  ab; die App enthält keinen Krypto-Code und kein WASM. Verschlüsselte Nachrichten erscheinen nur
  als Hinweis.
- **Keine Threads, Anrufe und Einstellungen.** Dafür verweist die App auf Element Web.
  Thread-Nachrichten erscheinen als gewöhnliche Nachrichten im Verlauf.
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
- **Kein Upload, keine Rechteänderung.** Die App teilt Dateien ausschließlich als Verweise, lädt
  sie nicht zum Homeserver hoch und liest ihren Inhalt nicht. Rechte und Freigaben bleiben in
  OpenCloud; die App ändert sie nicht.
- **Zugriff entscheidet OpenCloud.** Empfänger ohne Zugriff sehen keine Dateidaten, sondern nur den
  in der Nachricht gespeicherten Namen und den Hinweis „Kein Zugriff oder nicht mehr vorhanden“;
  die Karte verschafft keinen Zugriff auf die Datei.
- **Grenzen der Dateiauswahl im Schreibfeld:** Sie liefert pro Öffnen eine Datei, keine Ordner und
  keine Mehrfachauswahl. Mehrere Dateien lassen sich nacheinander anhängen; Ordner gibt es nur über
  „Im Chat teilen“.
- **Name im Verweis:** Der in der Matrix-Nachricht gespeicherte Name ist der Name zum Zeitpunkt des
  Teilens und für alle Mitglieder des Raums lesbar, auch für Mitglieder ohne Zugriff auf die Datei.
- **Andere Nachrichtenarten:** Bilder, native Matrix-Dateianhänge, Audio, Video, Standorte, Sticker
  und Umfragen erscheinen weiterhin als einzeiliger Hinweis („wird hier nicht angezeigt“).
- **Grenzen der Browser-Benachrichtigungen:** Sie funktionieren nur, solange OpenCloud in einem
  Browser-Tab geöffnet ist; bei geschlossenem Browser gibt es keinen Push, ein Service Worker wird
  nicht verwendet. Dafür verweist die App auf Element Web. Es gibt keinen Ton, Einstellungen je Raum
  bleiben Element Web überlassen. Auf Chrome für Android wirft `new Notification` ohne Service
  Worker eine Ausnahme, daher gibt es dort keine Benachrichtigungen. In unsicherem Kontext (`http`)
  ist die API nicht unterstützt. Die Erlaubnis gilt je Ursprung und damit für ganz OpenCloud. Sind
  zwei Tabs offen und der Raum im Vordergrund-Tab geöffnet, kann der andere Tab in seltenen
  Wettläufen trotzdem melden.
- **Glocke von OpenCloud nicht benutzt:** Die App verwendet die Benachrichtigungsanzeige von
  OpenCloud nicht. Eine zentrale Anzeige über die Glocke bräuchte einen Dienst auf dem Server.
- **Kein Kopfleisten-Symbol im Embed-Modus:** Dort fehlt der Erweiterungspunkt
  `app.runtime.header.right`.
- **Keine Räume für Freigaben oder persönliche Spaces.**
- **Verlassen des Space:** Wer den Space verlässt, bleibt im Raum, bis ein Moderator den Tab
  öffnet.
- **Ersteller des Space-Raums:** Im Raumformat 12 hat er die höchste Stufe; andere können ihn nicht
  entfernen.
- **Deaktivierter oder gelöschter Space:** Der Raum bleibt bestehen.
- **Neue Mitglieder des Space:** Sie kommen erst in den Raum, wenn ein anderes Mitglied den Tab
  öffnet; bis dahin sehen sie „kein Zugang“.
- **Formatierte Nachrichten nur aus Markdown.** `m.text` und `m.notice` mit
  `format: org.matrix.custom.html` werden aus dem Markdown-Text in `body` dargestellt (bei
  Bearbeitungen aus dem neuen `body`); `formatted_body` wird nie gelesen. HTML aus Nachrichten wird
  niemals als HTML übernommen, HTML im Markdown bleibt sichtbarer Text. Ohne `format`, bei zu
  langen oder zu tief verschachtelten Inhalten und bei Parserfehlern bleibt die Nachricht reiner
  Text. Links sind nur `http`/`https`; Bilder werden nicht geladen, sondern als Link gezeigt.
  Geschrieben wird nur reiner Text. Reaktionen sendet die App ausschließlich als 🛑 zum Abbrechen
  einer Agenten-Antwort; andere Reaktionen werden nicht angezeigt.
- **Assistenten und Modellanbieter:** Die App stellt Space-Räume mit gewünschten Assistenten auf
  „nur bei Ansprache“ (zum Beispiel `@claude` oder `@mistral`). Dazu setzt sie das Matrix-State-Event
  `io.mindroom.room_settings` mit State-Key `reply_mode` auf exakt `{"value":"mentions"}`:
  beim Anlegen über `initial_state` und vor
  Assistenten-Einladungen beim Abgleich. Fehlt der Zustand oder weicht er ab und darf die App ihn
  nicht schreiben, blockiert sie Assistenten-Einladungen; der Abgleich ist dann nur teilweise
  erfolgreich, die übrigen Schritte laufen weiter. Ohne gewünschte Assistenten liest oder schreibt
  die App diesen Zustand nicht. Ein Raum-Administrator kann den Modus über den MindRoom-Befehl
  `!reply_mode` ändern; der nächste Abgleich mit gewünschten Assistenten setzt ihn bei Schreibrecht
  wieder auf `mentions` zurück. Ist ein Assistent im Raum, gehen angesprochene Nachrichten samt
  dem von MindRoom mitgeschickten Verlauf an den Anbieter des Modells. Die App steuert weder diese
  Datenübertragung noch die Modellauswahl von MindRoom.
- **Popup-Blocker:** Blockiert der Browser das Anmeldefenster, bittet die App darum, Pop-ups für
  die Seite zu erlauben. Wird das Fenster geschlossen oder dauert die Anmeldung länger als fünf
  Minuten, bricht sie mit einem Hinweis ab.
- Verweigert der Browser `localStorage`, gilt die Sitzung nur bis zum Neuladen der Seite.

## Dateiverweise im Nachrichtenformat

Dateien und Ordner werden als Matrix-Textnachrichten (`m.room.message` mit `msgtype: "m.text"`)
gesendet. Das Feld `io.github.protronic.opencloud.file` trägt die geprüfte Referenz; `kind` ist
`"file"` oder `"folder"`:

```json
{
  "msgtype": "m.text",
  "body": "Bitte prüfen\nReport.pdf\nhttps://cloud.example.org/f/storage$space!report",
  "io.github.protronic.opencloud.file": {
    "id": "storage$space!report",
    "name": "Report.pdf",
    "kind": "file"
  }
}
```

Ohne optionalen Text besteht `body` aus `<Name>\n<Basisadresse>/f/<Id>`, mit nicht leerem Text aus
`<Text>\n<Name>\n<Basisadresse>/f/<Id>`. Ein `formatted_body` gibt es nicht. Die Basisadresse ist
die von OpenCloud Web; der permanente Link lautet `<Basisadresse>/f/<Id>`.

Weil die Nachricht `m.text` ist und der Link im `body` steht, zeigt Element Web sie als Text mit
Link. Die App erkennt auch permanente Links des eigenen OpenCloud in normalen Textnachrichten;
Adressen fremder Ursprünge werden nicht zu Karten. Beim Öffnen einer Karte baut die App die Adresse
stets aus der eigenen Basisadresse und der geprüften Id neu, niemals aus einer Nachricht.

## Entwicklung

Voraussetzungen: Node 24 und pnpm 11.9.0 (`packageManager` in `package.json`), wie im Build von
opencloud-compose. Abhängigkeiten stehen mit exakter Version in `package.json` und
`pnpm-lock.yaml`.

| Befehl                               | Wirkung                                                                            |
| ------------------------------------ | ---------------------------------------------------------------------------------- |
| `pnpm install`                       | Abhängigkeiten installieren (im CI `pnpm install --frozen-lockfile`)               |
| `pnpm run check`                     | Build nach `dist/web`, Typprüfung und Unit-Tests                                   |
| `pnpm run build`                     | nur der Build, mit Selbstprüfung (`scripts/check-build.mjs`)                       |
| `pnpm run release:zip`               | Build und geprüftes Release-Zip nach `dist/`                                       |
| `pnpm run check:types`               | nur die Typprüfung (`vue-tsc`)                                                     |
| `pnpm run test`                      | nur die Unit-Tests (Vitest, `tests/unit/`)                                         |
| `pnpm run test:harness`              | Browser-Test im Harness (Playwright)                                               |
| `pnpm run harness`                   | Harness-Seite zum Ansehen starten (`http://127.0.0.1:5325/`)                       |
| `pnpm run dev`                       | Build im Beobachtungsmodus                                                         |

Der Build prüft sich selbst: kein WASM, kein Krypto-Code, matrix-js-sdk (45.3.0) nur im eigenen
Chunk `sdk-*.mjs`, der erst beim Öffnen des Chats geladen wird. Für die Markdown-Darstellung ist
`marked` 18.4.2 als Tokenizer eingebunden; seine HTML-Ausgabe wird nicht verwendet.

### Lizenzdatei und Release-Zip

`third-party-licenses.ts` ist als Vite-Plugin in `vite.config.ts` eingehängt. In `generateBundle`
sammelt es die tatsächlich gebündelten npm-Pakete und schreibt
`dist/web/THIRD-PARTY-LICENSES.txt`. Der Kopf enthält die maschinenlesbare Liste
„Bundled packages (N):“ (`- name@version`); danach folgen je Paket `Package`, `Version`, `License`,
`Source` und der Lizenztext. Fehlender Lizenztext bricht den Build ab, ein fehlendes Feld `license`
ergibt `NOASSERTION`. Nicht gebündelte Pakete, insbesondere das Krypto-Paket, erscheinen nicht.

`scripts/check-build.mjs` prüft, dass die Datei vorhanden und nicht leer ist, der Eintrag
`Package: matrix-js-sdk` die Version aus `package.json` nennt und die Apache License 2.0 mit ihrem
Text enthalten ist. Jeder Eintrag braucht Version, Lizenz, Quelle und nicht leeren Text; die Liste
„Bundled packages“ muss mit den Einträgen übereinstimmen.

`pnpm run release:zip` führt den Build aus und schreibt ohne das Systemprogramm `zip` das Archiv
`dist/matrix-chat-<version>.zip`. Es enthält genau einen obersten Ordner `matrix-chat/` mit dem
vollständigen Inhalt von `dist/web`, also unter anderem `manifest.json`, die Einstiegsdatei,
`signin-callback.html`, `THIRD-PARTY-LICENSES.txt` und die Chunks. Das Skript liest das
Inhaltsverzeichnis wieder ein und prüft es; ausgegeben werden Pfad, Größe und SHA-256. Es wird kein
Release angelegt.

Zur manuellen Installation das Zip in das Apps-Verzeichnis von OpenCloud entpacken.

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
  `searchMinLength`, `notifications=false`, `assistantUser`, `assistantMatrixIds=<JSON-Array>`,
  `panel=header`. `notifications=false` schaltet im Harness Kopfleiste und Abgleich im Hintergrund
  ab. `assistantMatrixIds` erwartet ein JSON-Array. Die Option `panel=header` zeigt eine
  nachgebildete Kopfleiste mit Platzhalter-Route `#/harness-files`; die Chat-Ansicht bleibt über
  ihre Route erreichbar. Weitere Optionen für den Tab und den Dialog „Im Chat teilen“ siehe
  `runtime.ts`.
  `pickFile=<JSON-Array>` bildet die Dateiauswahl nach: Objekte liefern nacheinander Ressourcen,
  `null` bricht ab und `"error"` lässt die Auswahl fehlschlagen; die Aufrufe stehen in
  `window.__harnessPickFileCalls`. Ohne die Option gibt es keinen Knopf.
- `tests/mocks/homeserver.ts` ist ein nachgebildeter Homeserver: der OIDC-Server von Tuwunel
  (Registrierung, Anmeldung, Token, Widerruf), `/sync` und die Endpunkte des Chats. Die
  Unit-Tests verwenden ihn als `fetch`, die Browser-Tests beantworten damit die Anfragen der Seite
  und des Popups.
- `tests/mocks/userDirectory.ts` bildet die Graph-Benutzersuche ab. Die Fixture `directory`
  beantwortet damit Anfragen an `/graph/v1.0/users` am Harness-Ursprung; `runtime.ts` stellt der
  Ansicht dieselbe Suche wie OpenCloud über `fetch` bereit.
- `tests/mocks/driveItems.ts` bildet Graph-Ressourcen für Dateikarten ab. Wie der reale Server
  beantwortet der Mock `GET /graph/v1beta1/drives/<Drive-Id>/items/<Id>` mit HTTP 400
  (`id does not belong to a share jail`). Die Fixture `files` beantwortet deren DriveItem-Aufrufe;
  `runtime.ts` stellt den zwischengespeicherten Lookup für Ansicht und Tab bereit.
- Die Seite kann auch den Tab sowie über `?panel=share` den Dialog „Im Chat teilen“ zeigen. Für den
  Tab bildet `index.html` den scrollenden Sidebar-Body von OpenCloud Web 9.0.0 mit fester Höhe,
  Padding und den Flex-Wrappern ohne feste Höhe nach. `tests/harness/space-layout.spec.ts` prüft
  dadurch auch langen Verlauf, asynchrone Dateikarten, neue Nachrichten und Größenänderungen. Die
  Kopfleiste prüft `tests/harness/header.spec.ts`. `tests/harness/notificationApi.ts` bildet die
  Notification API per `addInitScript` samt Erlaubnis, Fokus und Sichtbarkeit nach;
  `tests/harness/notifications.spec.ts` prüft damit die Browser-Benachrichtigungen. Die übrigen
  Browser-Tests in `tests/harness/` prüfen Dateikarten und das Teilen; das Anhängen im Schreibfeld
  prüft `tests/harness/attach.spec.ts`.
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

6. **CSP** (`config/opencloud/csp.yaml`): Der Homeserver steht unter `connect-src`. Skripte, Styles
   und Icons kommen von OpenCloud selbst; Anfragen gehen an den Homeserver und für Graph an den
   eigenen OpenCloud-Ursprung. Das Anmeldefenster ist ein eigenes Popup. Die Dateiauswahl bettet
   die Dateien-App von OpenCloud dagegen in einem iframe desselben Ursprungs ein; die Standard-CSP
   erlaubt das mit `frame-src 'self'` (opencloud v9.3.0, `services/proxy/pkg/config/csp.yaml`). Das
   ist am Demo-Stack zu prüfen (keine CSP-Meldung in der Konsole).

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
- [ ] Nach „Anmelden“, „Abmelden“ und erneuter Anmeldung zeigt
      `GET /_matrix/client/v3/devices` genau einen Eintrag „OpenCloud Chat“ mit derselben Geräte-ID
      wie zuvor.
- [ ] Nach der zweiten Anmeldung kommt in Element Web unter „Nicht verifizierte Geräte“ kein
      weiterer Eintrag hinzu.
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
- [ ] Aufgabenlisten zeigen Kästchen und Text in einer Zeile mit hängendem Einzug; die Vorschau
      formatierter Nachrichten enthält keine Markdown-Zeichen. Beides im hellen und dunklen Design
      prüfen.

**Kopfleiste und Abgleich im Hintergrund**

- [ ] Platz und Aussehen des Symbols in der echten Kopfleiste stimmen im hellen und dunklen Thema
      sowie in schmalen Fenstern.
- [ ] Der Zähler stimmt bei echten Nachrichten von Tuwunel: Er summiert `notification_count` und
      offene Einladungen und zeigt über 99 „99+“.
- [ ] Das Symbol ist in Dateien, Admin-Einstellungen und anderen Apps sichtbar; bei
      `notifications: false` erscheint es nicht.
- [ ] Ein Klick öffnet die Chat-Ansicht; ist genau ein Raum ungelesen und keine Einladung offen,
      öffnet er diesen Raum direkt.
- [ ] Ohne Chat-Sitzung und nach „Abmelden“ erscheinen kein Symbol und kein Anmeldefenster. Nach
      „Abmelden“ stoppt der Abgleich im Hintergrund, ohne Sitzung findet kein Aufruf am Homeserver
      statt.
- [ ] Solange Chat-Ansicht, Space-Tab oder Dialog „Im Chat teilen“ geöffnet sind, ruht der Abgleich
      im Hintergrund; nach dem Schließen läuft er wieder. Über diese Zustände und mit mehreren
      Browser-Tabs hinweg ist höchstens ein `/sync`-Aufruf je Tab offen.

**Browser-Benachrichtigungen**

- [ ] Der Schalter ist standardmäßig aus; `notifications: false` blendet ihn aus und unterdrückt
      Benachrichtigungen.
- [ ] In Chrome und Firefox fragt das Einschalten die Erlaubnis ab; echte Benachrichtigungen
      erscheinen für neue Nachrichten und Einladungen. Ein Klick holt das Fenster nach vorn,
      schließt die Benachrichtigung und öffnet den Raum; bei einer Einladung öffnet er die Ansicht
      ohne Raum.
- [ ] Eine verweigerte Erlaubnis wird erklärt; nach erneuter Erlaubnis in den Browser-Einstellungen
      funktionieren die Benachrichtigungen wieder.
- [ ] Bei zwei offenen Tabs erscheint dieselbe Benachrichtigung nur einmal.
- [ ] Das Betriebssystem spielt bei den stumm geschalteten Benachrichtigungen keinen Ton ab.

**Lizenzdatei und Release-Zip**

- [ ] `https://<OpenCloud-Host>/assets/apps/matrix-chat/THIRD-PARTY-LICENSES.txt` ist abrufbar.
- [ ] Die Installation aus dem Zip funktioniert in einem echten OpenCloud.
- [ ] Die Lizenzangaben sind vollständig und richtig; die enthaltenen Lizenztexte wurden geprüft.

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
- [ ] Ein langer Verlauf mit Dateikarten scrollt nur innerhalb des Tabs: Raumkopf und Schreibfeld
      bleiben sichtbar, der Sidebar-Container selbst scrollt nicht. Neue Nachrichten halten das
      Ende, „Ältere Nachrichten laden“ die Leseposition; das gilt auch nach einer Größenänderung
      der Seitenleiste.
- [ ] Raum anlegen als Verwalter; Mitglieder mit „Kann bearbeiten“ und „Kann ansehen“ sowie ein
      Mitglied aus einer Gruppe kommen in den Raum.
- [ ] Ein neues Mitglied des Space kommt nach dem Öffnen des Tabs durch ein anderes Mitglied in den
      Raum.
- [ ] Ein entferntes Mitglied ist nach dem Öffnen des Tabs durch einen Verwalter nicht mehr im Raum.
- [ ] Mit MindRoom und gültiger Assistenten-Konfiguration: `kiext` in den Space aufnehmen und den
      Tab öffnen; die Assistenten werden eingeladen und treten bei. Den Tab als Verwalter erneut
      öffnen; sie bleiben Mitglieder. `kiext` aus dem Space entfernen und den Tab als Verwalter
      öffnen; die Assistenten sind entfernt.
- [ ] Element Web zeigt den Raum unter demselben Alias.
- [ ] Die Konsole zeigt keine CSP-Meldung.

**Dateien**

- [ ] „Im Chat teilen“ funktioniert auf einer Datei und auf einem Ordner; in einem Projekt-Space ist
      der Raum des Space vorausgewählt.
- [ ] Die Karte öffnet die Datei in OpenCloud; ein Mitglied ohne Zugriff sieht den Hinweis „Kein
      Zugriff oder nicht mehr vorhanden“.
- [ ] Das Anhängen über das Schreibfeld funktioniert mit einer und mit mehreren Dateien.
- [ ] Element Web zeigt dieselbe Nachricht als Text mit Link.
- [ ] Eine Nachricht mit einem Link auf eine fremde Adresse wird nicht zur Karte.
- [ ] Beim Teilen, Anhängen und Öffnen von Dateikarten zeigt die Konsole keine CSP-Meldung.
- [ ] Der Auswahl-Dialog lädt ohne CSP-Meldung; der iframe desselben Ursprungs ist durch
      `frame-src 'self'` erlaubt.
- [ ] Eine Datei aus „Mit mir geteilt“ lässt sich auswählen beziehungsweise teilen und anschließend
      öffnen.
- [ ] Für ein Mitglied ohne Zugriff ist festgehalten, welchen HTTP-Status OpenCloud tatsächlich
      antwortet, und die Karte zeigt dadurch den Hinweis ohne Zugriff.
- [ ] Die Auswahl startet in der Ansicht „Chat“ im persönlichen Space und im Tab der Seitenleiste im
      aktuellen Space.

**Aussehen**

- [ ] Helles und dunkles Thema von OpenCloud.
- [ ] Schmale Fenster (unter 48rem): Umschaltung zwischen Raumliste und Unterhaltung.
- [ ] Wortlaut der Hinweistexte, deutsch und englisch.
