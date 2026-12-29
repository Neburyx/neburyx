# Neburyx documentation

Neburyx is a graph investigation workbench that runs on top of the graph database you already have. It is for analysts who investigate fraud, claims and similar networks. It builds a bounded, readable network around an entity, explains each link with its source evidence, and only reads from your graph database. It supports graph databases that speak Bolt and Cypher, such as Neo4j ([supported graph databases](install.md#supported-graph-databases)).

## Quick start

1. **[Install Neburyx](install.md#install-without-cloning-the-repository)**: run it on your own machine with Docker Compose, with no clone of the repository.
2. **[Load the demo data](try-with-demo-data.md)**: no graph of your own yet? Start a throwaway Neo4j with a few hundred synthetic nodes.
3. **[Follow the user guide](guide/index.md)**: walk through the app, screen by screen.

## Set it up and run it

- [Using Neburyx](using-neburyx.md): what each part of the app does, what it needs from whoever runs it, and what it does not do.
- [Mapping guide](mapping-guide.md): tell Neburyx where your graph database is and what the labels and properties of your graph mean.
- [Configuration](configuration.md) and [Set up sign-in](identity.md).
- [Switch the AI features on](ai-preview.md) and [Evidence packs](evidence-packs.md): Ask, the case summary and the assistant need an Anthropic key and are off without one, and evidence packs and sign-in are off until you set them up.

## How it is built

- [Technical architecture](technical-architecture.md): the gate every read goes through, the mapping, the templates, the API, security and testing, with the decisions behind them.
- [Kit artifacts](kit-artifacts.md): where the vendored Neburyx Kit libraries come from and how a build checks them.
- [All pages, with a line on each](README.md).

## Source and releases

Neburyx is open source under Apache-2.0. The code and the issue tracker are on [GitHub](https://github.com/Neburyx/neburyx), and the [releases](https://github.com/Neburyx/neburyx/releases/latest) are listed there.
