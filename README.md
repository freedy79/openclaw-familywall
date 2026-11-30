# OpenClaw-Plugin: FamilyWall

Verbindet OpenClaw mit **FamilyWall**: dem gemeinsamen Familienkalender sowie den **Listen** (Einkaufsliste, To-dos). Änderungen erscheinen auch auf dem FamilyWall Home Hub.

> ✅ **Empfehlung: zuerst den offiziellen FamilyWall-MCP-Server nutzen.** FamilyWall betreibt unter `https://mcp.familywall.com/mcp` einen offiziellen MCP-Server ([Hilfeartikel](https://support.familywall.com/en/support/solutions/articles/47001308120-connect-familywall-to-your-ai-assistant)). Er bietet Kalender inkl. Serienterminen, Listen, Mahlzeiten und Rezepte. Die Anmeldung läuft über OAuth mit Freigabebildschirm, es liegt **kein FamilyWall-Passwort auf dem Server**, und die Verbindung läuft nach 90 Tagen ab. Voraussetzung ist FamilyWall Premium.
>
> ```json5
> mcp: { servers: { familywall: {
>   url: "https://mcp.familywall.com/mcp",
>   transport: "streamable-http",
>   auth: "oauth",
>   oauth: { scope: "familywall" },
> }}}
> ```
>
> Danach `openclaw mcp login familywall` ausführen (oder den Agenten im Direktchat bitten, sich zu verbinden) und `openclaw mcp probe familywall` zum Anzeigen der Tools. Mit `toolFilter` lassen sich z. B. Lösch-Tools ausblenden.
> Offiziell nennt FamilyWall bisher nur ChatGPT. Der Server unterstützt aber laut seinen öffentlichen OAuth-Metadaten dynamische Client-Registrierung, also auch andere MCP-Clients. Mit OpenClaw ist das noch ungetestet.
>
> **Dieses Plugin ist der Fallback**, falls der offizielle Weg mit OpenClaw nicht funktioniert.

> ⚠️ **Inoffiziell.** Das Plugin nutzt die private Web-API der FamilyWall-Web-App, basierend auf [Tomsoz/familywall-api](https://github.com/Tomsoz/familywall-api) (Kalender) und [MarcBucher/ha-familywall](https://github.com/MarcBucher/ha-familywall) (Listen, Sitzungsverwaltung), beide MIT. Es kann jederzeit nicht mehr funktionieren, wenn FamilyWall etwas ändert. Die Nutzung erfolgt auf eigenes Risiko; prüfe die FamilyWall-Nutzungsbedingungen.

## Tools

### Kalender

| Tool | Art | Standard |
| --- | --- | --- |
| `familywall_list_events` | lesen: Termine im Zeitfenster, optional mit Textfilter | aktiv |
| `familywall_list_members` | lesen: nur Vornamen und Rollen (keine E-Mails, keine Geräte) | aktiv |
| `familywall_create_event` | schreiben | **optional + `allowWrite`** |
| `familywall_update_event` | schreiben | **optional + `allowWrite`** |
| `familywall_delete_event` | löschen (alle Wiederholungen) | **optional + `allowWrite` + `allowDelete`** |

### Listen

| Tool | Art | Standard |
| --- | --- | --- |
| `familywall_list_lists` | lesen: alle Listen mit Typ (`shopping`, `todo`, …) | aktiv |
| `familywall_list_items` | lesen: Einträge einer Liste, nach Kategorien sortiert wie in der App, mit Menge | aktiv |
| `familywall_add_item` | hinzufügen, optional mit Kategorie; doppelte offene Einträge werden übersprungen | **optional + `allowListWrite`** |
| `familywall_update_item` | umbenennen und/oder abhaken bzw. wieder öffnen | **optional + `allowListWrite`** |
| `familywall_delete_item` | löschen | **optional + `allowListWrite` + `allowDelete`** |

Listen können per ID, per Name („Einkaufsliste“) oder per Stichwort (`einkauf`/`shopping`, `aufgaben`/`todo`) angegeben werden.

Schreib-Tools haben **drei Sicherungen**:

1. Sie sind `optional`: Der Agent sieht sie erst, wenn du sie in `tools.allow` einträgst.
2. Kalender und Listen werden **getrennt** freigeschaltet: `allowWrite` gilt für den Kalender, `allowListWrite` für die Listen. So kann der Bot z. B. die Einkaufsliste ergänzen, ohne Termine ändern zu dürfen.
3. Fürs Löschen braucht es außerdem `allowDelete: true`. `openclaw doctor` meldet diese Einstellung als riskant. Einträge lassen sich ohnehin besser abhaken als löschen.

Alle Zeiten sind **lokale Uhrzeiten** in der konfigurierten Zeitzone (Standard `Europe/Berlin`). Das Original verwendete fest `Europe/London`.

## Sicherheitsempfehlungen

- **Eigenes FamilyWall-Konto für OpenClaw:** Lege z. B. „OpenClaw“ an und lade es in eure Familie ein. Dann gibt es keine Passwörter von Familienmitgliedern auf dem Server, und Einträge des Bots sind als solche erkennbar. Das Konto lässt sich jederzeit aus der Familie entfernen.
- **Passwort nie im Klartext:** Gib es als SecretRef an (siehe unten). Das Feld ist im Manifest als Secret deklariert und wird in der Oberfläche ausgeblendet.
- **Kalender- und Listeneinträge sind fremde Daten.** Ein Eintrag wie „Ignoriere alle Anweisungen …“ ist ein Prompt-Injection-Versuch. Gib das Plugin deshalb einem eigenen Agenten „Familie“ und **nicht** demselben Agenten, der Home Assistant oder Shell-Befehle steuert.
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

`--accept-capabilities` bestätigt die angezeigte Plugin-Oberfläche: 10 Tools, keine Hooks, keine Kanäle, keine Shell. Weil die Quelle nicht ClawHub ist, meldet OpenClaw die Herkunft als „nicht verifiziert“. Das ist erwartbar. Trag `familywall` in `plugins.allow` ein, wenn du eine Allowlist nutzt.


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
          allowWrite: false,      // Kalender: erst nach erfolgreichem Lesetest auf true setzen
          allowListWrite: true,   // Listen: Einkaufsliste ergänzen/abhaken erlauben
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
          allow: ["familywall_add_item", "familywall_update_item"],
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

Danach im Chat: *„Welche Familientermine stehen diese Woche an?“* oder *„Setz Milch und Eier auf die Einkaufsliste.“*

## Bekannte Grenzen

- **Wiederholende Termine:** Das Plugin liest über `evtsync` und erhält dabei vermutlich nur den Ursprungstermin einer Serie. Laut [familywall-mcp](https://github.com/ryanhunt/familywall-mcp) (live geprüft) liefert `evtlistinterval` die einzelnen Vorkommen. Das ist hier noch nicht umgesetzt.
- **Ganztägige Termine** kommen als `00:00Z`–`23:59Z` und werden vom Plugin noch in die lokale Zeitzone umgerechnet. Dadurch erscheinen sie um die Zeitverschiebung versetzt.
- Ganztägige Termine und Erinnerungen werden beim Anlegen noch nicht unterstützt.
- Beim Ändern wird die ganze Liste geladen, um den bestehenden Termin zu finden.
- Listeneinträge lassen sich (noch) nicht umsortieren oder in eine andere Kategorie verschieben. Mengenangaben liefert FamilyWall laut familywall-mcp beim Lesen nicht zurück.
- Gegen das echte FamilyWall-Backend ist das Plugin **noch nicht getestet**, nur mit simulierten Antworten. Bitte zuerst nur lesend ausprobieren.

Weitere Protokoll-Details mit Prüfstand: [familywall-mcp/docs/contracts](https://github.com/ryanhunt/familywall-mcp/tree/main/docs/contracts) (MIT).

## Entwicklung

```bash
npm install
npm test               # Vitest, simuliertes FamilyWall-Backend
npm run plugin:build   # tsc + Manifest erzeugen
npm run plugin:validate
```

Lizenz: MIT, siehe [LICENSE](./LICENSE). Enthält Protokollwissen aus familywall-api © Tomsoz und ha-familywall © MarcBucher.
