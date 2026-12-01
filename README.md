# Shugo-Eventplaner 📅

Discord-Bot zum Planen von **Gruppen (max. 5)** und **Raids (max. 10)**: Mitglieder melden sich per Klassen-Auswahl an, Überzählige landen auf der Reserve. Events werden in PostgreSQL gespeichert und überstehen Neustarts.

## Funktionen

| Funktion | Beschreibung |
|---|---|
| **DM-Wizard** (`/event-create`) | Schritt für Schritt per Direktnachricht: Modus → Aufstellung → Inhalt/Dungeon → Termin → Beschreibung. Mit „Abbrechen“-Knopf oder Text `abbrechen`. |
| **Termin-Eingabe** | Versteht `25.10.2026 20:00`, `25.10. 20:00`, `heute 20:00`, `morgen 19:30`, `Freitag 20 Uhr`, `2026-10-25 20:00`. Ungültige Daten und Termine in der Vergangenheit werden abgelehnt. Die Zeitzone ist immer Deutschland, egal wo der Server läuft. |
| **Discord-Zeitstempel** | Jeder sieht die Startzeit in seiner eigenen Zeitzone, dazu einen Countdown („in 3 Stunden“). |
| **Anmeldung & Reserve** | Klasse wählen = anmelden, erneut wählen = Klasse wechseln (Platz bleibt). Nach der Anmeldung kommt eine private Rückmeldung: Aufstellung oder Reserve-Platz. |
| **Aufstellung (Rollen)** | Beim Erstellen wird die Aufstellung je Gruppe gewählt: *Standard* (1 Tank · 1 Heiler · 3 frei), *Mit Support* (1 Tank · 1 Heiler · 1 Support · 2 frei), *Ohne Vorgabe* oder *Eigene…* (Anzahl Tank/Heiler/Support/DD je Gruppe). Ein Raid (10) besteht aus **2 Gruppen à 5**, jede mit eigenen Rollen-Plätzen. Freie Plätze kann jede Rolle belegen; ist für die eigene Rolle nichts mehr frei, geht es auf die Reserve. Vorlagen stehen in `src/config.js` (`SETUP_PRESETS`), die Verteilung in `src/roster.js`. |
| **Kantor** | Zählt als Support, kann sich aber auch „als Heiler“ oder „als DD“ anmelden und belegt dann den passenden Platz. |
| **Nachrücken** | Sagt jemand ab, rückt der erste Reservist nach und bekommt eine DM. |
| **Zusammensetzung** | Zeigt Tanks, Heiler, Support und DDs an und warnt, wenn Tank oder Heiler fehlen. |
| **Erinnerung** | DM an alle Angemeldeten X Minuten vor dem Start (Standard: 15). |
| **⚙️ Verwalten** | Für Ersteller und Moderatoren: Zeit ändern (Angemeldete werden informiert), Titel und Beschreibung bearbeiten, alle Teilnehmer anpingen, Teilnehmer entfernen, Event absagen (alle bekommen eine DM). |
| **Live-Dashboard** (`/dashboard`) | Angepinnte Übersicht aller Events des Servers, sortiert nach Startzeit. Erneutes `/dashboard` ersetzt das alte. |
| **`/events`** | Private Liste aller geplanten Events. |
| **`/meine-events`** | Private Liste, wo man angemeldet ist (Aufstellung/Reserve, Klasse). |
| **Auto-Delete** | Event-Nachricht verschwindet X Minuten nach dem Start (Standard: 30). |
| **Aufräumen** | Wird eine Event-Nachricht oder ein Kanal manuell gelöscht, wird auch der DB-Eintrag entfernt. |

## Einrichtung

1. Bot im [Discord Developer Portal](https://discord.com/developers/applications) anlegen und unter *Bot* den **Message Content Intent** aktivieren.
2. Den Bot mit den Rechten *Nachrichten senden*, *Links einbetten*, *Nachrichten verwalten* (zum Anpinnen des Dashboards) und *Nachrichtenverlauf lesen* einladen.
3. Umgebungsvariablen setzen (siehe `.env.example`):

| Variable | Pflicht | Standard | Bedeutung |
|---|---|---|---|
| `DISCORD_TOKEN` | ja | – | Bot-Token |
| `DATABASE_URL` | ja | – | PostgreSQL-Verbindung (z.B. von Railway) |
| `PGSSLMODE` | nein | SSL an | `disable` für lokale DB ohne SSL |
| `AUTO_DELETE_DELAY_MINUTES` | nein | `30` | Löschen X Min. nach Start |
| `REMINDER_MINUTES` | nein | `15` | Erinnerung X Min. vor Start (`0` = aus) |
| `WIZARD_TIMEOUT_MINUTES` | nein | `30` | Unvollständige Event-Erstellung verfällt |
| `IMAGE_BASE_URL` | nein | Upstream-Repo | Basis-URL der Hintergrundbilder |

4. Starten:

```bash
npm install
npm start
```

Die Datenbanktabellen werden beim Start automatisch angelegt bzw. migriert. Bestehende Daten aus v8 bleiben erhalten.

## Rechte

- `/event-create`, `/events`, `/meine-events`: alle Mitglieder
- `/dashboard`: standardmäßig nur mit *Nachrichten verwalten* (in den Server-Einstellungen unter *Integrationen* anpassbar)
- **⚙️ Verwalten** am Event: Ersteller sowie Mitglieder mit *Nachrichten verwalten* oder *Events verwalten*

## Entwicklung

```bash
npm test
```

Die Tests prüfen den Zeit-Parser (inkl. Sommer-/Winterzeit), Embeds und Discord-Limits, die DB-Migration (In-Memory-PostgreSQL mit `pg-mem`) und einen kompletten Bot-Durchlauf mit simuliertem Discord-Client.

Aufbau:

```
index.js          Bot: Wizard, Interaktionen, Hintergrund-Aufgaben
src/config.js     Inhalte (Dungeons, Raids, Klassen), Einstellungen
src/time.js       Termin-Parser & Formatierung (Europe/Berlin)
src/db.js         PostgreSQL-Schema, Migration, Zugriff
src/embeds.js     Event-/Dashboard-Embeds und Komponenten
src/commands.js   Slash-Commands
test/             Tests (node:test)
```

*Code by Cyrill*
