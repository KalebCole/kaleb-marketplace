# Feature name: states

```mermaid
stateDiagram-v2
    [*] --> Empty
    Empty --> Loading: open screen
    Loading --> Ready: data arrives
    Loading --> Error: request fails
    Ready --> Stale: no refresh for 15 min
    Stale --> Loading: tap refresh
    Ready --> Offline: connection lost
    Offline --> Ready: connection back
    Error --> Loading: tap retry
```

| State | Artboard | Notes |
| --- | --- | --- |
| Empty | 01-empty.html | Silent: no filler copy |
| Ready | 02-ready.html | The happy path |
