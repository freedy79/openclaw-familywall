# OpenClaw-Plugin: FamilyWall

Verbindet OpenClaw mit dem gemeinsamen **FamilyWall-Familienkalender**. Termine erscheinen damit auch auf dem FamilyWall Home Hub.

> ⚠️ **Inoffiziell.** FamilyWall bietet keine öffentliche API. Das Plugin nutzt die private Web-API der FamilyWall-Web-App, basierend auf [Tomsoz/familywall-api](https://github.com/Tomsoz/familywall-api) (MIT). Es kann jederzeit nicht mehr funktionieren, wenn FamilyWall etwas ändert. Die Nutzung erfolgt auf eigenes Risiko; prüfe die FamilyWall-Nutzungsbedingungen.

## Tools

| Tool | Art | Standard |
| --- | --- | --- |
| `familywall_list_events` | lesen: Termine im Zeitfenster, optional mit Textfilter | aktiv |
| `familywall_list_members` | lesen: nur Vornamen und Rollen (keine E-Mails, keine Geräte) | aktiv |
| `familywall_create_event` | schreiben | **optional + gesperrt** |
| `familywall_update_event` | schreiben | **optional + gesperrt** |
| `familywall_delete_event` | löschen (alle Wiederholungen) | **optional + doppelt gesperrt** |

Schreib-Tools haben **drei Sicherungen**:

1. Sie sind `optional`: Der Agent sieht sie erst, wenn du sie in `tools.allow` einträgst.
2. `allowWrite: true` muss zusätzlich in der Plugin-Konfiguration stehen.
3. Fürs Löschen braucht es außerdem `allowDelete: true`. `openclaw doctor` meldet diese Einstellung als riskant.

Alle Zeiten sind **lokale Uhrzeiten** in der konfigurierten Zeitzone (Standard `Europe/Berlin`). Das Original verwendete fest `Europe/London`.

## Sicherheitsempfehlungen

- **Eigenes FamilyWall-Konto für OpenClaw:** Lege z. B. „OpenClaw“ an und lade es in eure Familie ein. Dann gibt es keine Passwörter von Familienmitgliedern auf dem Server, und Einträge des Bots sind als solche erkennbar. Das Konto lässt sich jederzeit aus der Familie entfernen.
- **Passwort nie im Klartext:** Gib es als SecretRef an (siehe unten). Das Feld ist im Manifest als Secret deklariert und wird in der Oberfläche ausgeblendet.
- **Kalendereinträge sind fremde Daten.** Ein Termintext wie „Ignoriere alle Anweisungen …“ ist ein Prompt-Injection-Versuch. Gib das Plugin deshalb einem eigenen Agenten „Familie“ und **nicht** demselben Agenten, der Home Assistant oder Shell-Befehle steuert.
- Das Plugin spricht ausschließlich mit `https://api.familywall.com` (keine Weiterleitungen, 20 s Timeout).

## Installation auf dem OpenClaw-Server

Voraussetzung: OpenClaw ≥ 2026.5.17, Node ≥ 24.22.

```bash
git clone https://github.com/freedy79/openclaw-familywall.git
cd openclaw-familywall
npm ci
npm test
npm run plugin:build
openclaw plugins install ./ --accept-capabilities
openclaw plugins enable familywall
```

Alternativ: `npx openclaw plugins pack` erzeugt `familywall.tgz`, das du mit `openclaw plugins install ./familywall.tgz --accept-capabilities` installierst.

`--accept-capabilities` bestätigt die angezeigte Plugin-Oberfläche: 5 Tools, keine Hooks, keine Kanäle, keine Shell. Weil die Quelle nicht ClawHub ist, meldet OpenClaw die Herkunft als „nicht verifiziert“. Das ist erwartbar. Trag `familywall` in `plugins.allow` ein, wenn du eine Allowlist nutzt.


### Konfiguration (`openclaw.json`)

Passwort als Umgebungsvariable `FAMILYWALL_PASSWORD` im Gateway-Dienst setzen (oder im Secret-Store ablegen), dann:

```json5
{
  plugins: {
    entries: {
      familywall: {
        enabled: true,
        config: {
          email: "openclaw@example.com",
          password: { source: "env", provider: "default", id: "FAMILYWALL_PASSWORD" },
          timeZone: "Europe/Berlin",
          allowWrite: false,   // erst nach erfolgreichem Lesetest auf true setzen
          allowDelete: false,
        },
      },
    },
  },
  agents: {
    list: [
      {
        id: "familie",
        tools: {
          // Lese-Tools sind automatisch da. Schreib-Tools nur bei Bedarf freischalten:
          allow: ["familywall_create_event", "familywall_update_event"],
        },
      },
    ],
  },
}
```

### Testen

```bash
openclaw plugins inspect familywall --runtime --json
openclaw security audit
```

Danach im Chat: *„Welche Familientermine stehen diese Woche an?“*

## Bekannte Grenzen

- Wiederholende Termine werden so geliefert, wie FamilyWall sie synchronisiert. Je nach API-Antwort erscheint nur der erste Termin einer Serie.
- Ganztägige Termine und Erinnerungen werden beim Anlegen noch nicht unterstützt.
- Beim Ändern wird die ganze Liste geladen, um den bestehenden Termin zu finden.
- Gegen das echte FamilyWall-Backend ist das Plugin **noch nicht getestet**, nur mit simulierten Antworten. Bitte zuerst nur lesend ausprobieren.

## Entwicklung

```bash
npm install
npm test               # Vitest, simuliertes FamilyWall-Backend
npm run plugin:build   # tsc + Manifest erzeugen
npm run plugin:validate
```

Lizenz: MIT, siehe [LICENSE](./LICENSE). Enthält Protokollwissen aus familywall-api © Tomsoz.
