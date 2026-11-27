<h1 align="center">


  <img src="https://github.com/user-attachments/assets/d3e69ed5-9bd7-4dec-90e3-3dcd449bb5df" height="200" alt="Thanatology">
  <br/>
  Thanatology
</h1>



Thanatology is a project built using the Tauri framework to deliver a cross-platform digital forensics desktop application. It leverages the power of the [Exhume toolkit](https://www.forensicxlab.com/docs/exhume) as a core library and uses React with MUI to showcase how a modern application **tailored for law enforcement** can be developed. The goal of Thanatology is to provite an all in one Framework to perform Post-Mortem Analysis, Malware Analysis and Memory Analysis. The project is also meant to include helpfull judicial tools for a court acceptable digital forensics report.

> [!IMPORTANT]
> This project is in active developpement and is only available in alpha. It has not yet released in it's stable version.

# Join the community

We intend to build a community to participate to the creation of this tool. Join the Discord server [here](Discord) !

# Testing

Development tooling requires Node.js 22.18+ on the 22 LTS line, or Node.js 24+.

For local development, keep the two source repositories side by side:

```
git clone https://github.com/forensicxlab/exhume
git -C exhume submodule update --init --recursive
git clone https://github.com/forensicxlab/thanatology
cd thanatology
npm ci
npm run tauri dev
```

Run the complete JavaScript regression suite with `npm test`, or just the
conversation tests with `npm run test:discussions`. Tests live in `tests/`;
build and release helpers live in `scripts/`. Use `npm run build` to check the
TypeScript application and generate the production frontend.

On Apple Silicon, `npm run macos:build:signed-debug` builds a local debug app
using an installed Developer ID Application certificate selected by
`APPLE_SIGNING_IDENTITY`. It verifies the app and bundled libraries without
launching or notarizing the app.
