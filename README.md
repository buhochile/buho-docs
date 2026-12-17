<div align="center">
    <h1><b>Docmost</b></h1>
    <p>
        Open-source collaborative wiki and documentation software.
        <br />
        <a href="https://docmost.com"><strong>Website</strong></a> | 
        <a href="https://docmost.com/docs"><strong>Documentation</strong></a>
    </p>
</div>
<br />

> [!NOTE]  
> Docmost is currently in **beta**. We value your feedback as we progress towards a stable release.\
> 

## Deployment of Buho Docs

Production (`https://docs.buhochile.com`) runs on AWS and is defined as an AWS CDK app in [`infra/`](infra), stack `buho-docs-prod`. It replaced the earlier Pulumi project.

- **Every merge to `main` deploys** through the GitHub Actions workflow `.github/workflows/deploy.yml`, except changes that only touch `docs/`, `deployment/` or markdown files. Pull requests only run the tests (`infra/`: type check and Jest).
- To change the infrastructure, edit `infra/`, run `npm test` there, and look at `npx cdk diff` before opening a pull request.
- The full guide (what the stack contains, how to read a `cdk diff`, rollback, the secrets) is [`docs/CDK_DEPLOYMENT.md`](docs/CDK_DEPLOYMENT.md).

> [!NOTE]
> Currently this project has only one environment, *prod*.


## Getting started
To get started with Docmost, please refer to our [documentation](https://docmost.com/docs).

## Features
- Real-time collaboration
- Diagrams (Draw.io, Excalidraw and Mermaid)
- Spaces
- Permissions management
- Groups
- Comments
- Page history
- Search
- File attachment

#### Screenshots
<p align="center">
<img alt="home" src="https://docmost.com/screenshots/home.png" width="70%">
<img alt="editor" src="https://docmost.com/screenshots/editor.png" width="70%">
</p>

### Contributing 
See the [development documentation](https://docmost.com/docs/self-hosting/development)
