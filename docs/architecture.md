---
title: Architecture & request flow
parent: Features
nav_order: 5
---

# Architecture & request flow

## Architecture graph

Purple button in the top bar, or *Show Architecture Graph* in the command palette.

Every module (or file) is placed in its layer — **UI → API → Service → Data access → Database** — with:

- import / call dependencies,
- **frontend → backend HTTP** edges (fetch / axios calls matched to the real endpoints),
- the **tables and collections** the code reads and writes (SQL, JPA / SQLAlchemy / Django models, Firestore, MongoDB).

Scroll to zoom, drag to move, click for details (what it uses, what uses it, its files), double-click to drill in.
**✨ Explain this architecture** gives a plain-language tour including risks.

## Request flow

Right-click an endpoint in the API panel → *Show request flow*, click **Request flow** above a route in the code, or
right-click a function name in the editor → **Code flow** → *Request flow diagram*. You get a lane diagram from the UI code that calls it, through handler → services →
repositories, down to each table with SELECT / INSERT / UPDATE / DELETE. Every step is clickable.

From the diagram: **Try it** (API tester), **Breakpoints on each step**, **Snapshot each step**, **✨ Explain this flow**.

Static analysis is fast (a 50k-line backend in under a second) but not magic: dynamic routing or very generic method names
can't always be resolved. Those spots are listed under *Not resolved automatically* — **Complete with AI** fills them in.

The AI can open these diagrams for you (`show_request_flow`) and use the analysis itself (`get_architecture`, `get_request_flow`).
