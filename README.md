# Chat für OpenCloud

OpenCloud-Web-Extension (`matrix-chat`), die einen Matrix-Chat in OpenCloud einbindet. Die
Benutzer melden sich mit ihrem OpenCloud-Konto an; der Chat soll Spaces und Dateien kennen und die
Dialoge von OpenCloud nutzen.

**Stand:** Das Repository ist angelegt, die Extension entsteht gerade (Phase 1 des Plans).

- Homeserver, Element Web und der Keycloak-Client kommen aus
  [protronic/opencloud-compose](https://github.com/protronic/opencloud-compose) (Verzeichnis
  `matrix/`). Dort wird die Extension auch gebaut und ausgerollt.
- Plan und Entscheidungen: `matrix/PLAN.md` in opencloud-compose und
  [protronic/opencloud-compose#29](https://github.com/protronic/opencloud-compose/issues/29).
