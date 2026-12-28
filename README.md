# Nuwax Mobile

[中文文档](./README_CN.md)

A cross-platform AI agent mobile application built with UniApp X, supporting Android, iOS, HarmonyOS, H5 and WeChat Mini Program.

## Features

- 🤖 **AI Agent Platform** - Browse, search, and interact with AI agents
- 💬 **Intelligent Chat** - Real-time streaming conversations with AI agents
- 📝 **Markdown Rendering** - Rich text display with code highlighting and LaTeX support
- 🎙️ **Voice Input** - Voice-to-text input capability
- 📁 **File Preview** - Support for various document formats (DOCX, XLSX, PPTX, PDF, images)
- 🔐 **Multiple Login Methods** - Phone, WeChat authorization, and more

## Tech Stack

- **Framework**: [UniApp X](https://uniapp.dcloud.io/) (Vue 3)
- **Build Tool**: HBuilderX
- **Languages**: UTS (UniApp TypeScript), Vue
- **Platforms**: Android, iOS, HarmonyOS, H5, WeChat Mini Program

Start with `main.uts`, `App.uvue` and `pages.json`. Find pages in `pages/` and `subpackages/`, shared components in `components/` and API requests in `servers/`.

## Getting Started

### Prerequisites

- [Node.js](https://nodejs.org/) 24 + pnpm 10 (as used in CI)
- [HBuilderX](https://www.dcloud.io/hbuilderx.html) (recommended for UniApp X development)
- [WeChat DevTools](https://developers.weixin.qq.com/miniprogram/dev/devtools/download.html) (for Mini Program)

### Installation

```bash
# Clone the repository
git clone https://github.com/nuwax-ai/nuwax-mobile.git

# Install dependencies
pnpm install --frozen-lockfile
```

Maintainers should identify both remotes by URL with `git remote -v`. See the [repository guidelines](AGENTS.md#分支与交付).

### Development

#### H5 Development

Run the H5 development server via HBuilderX:
1. Open the project in HBuilderX
2. Click "Run" → "Run to Browser" → "Chrome"

The H5 version is deployed at `{domain}/m/` path.

#### WeChat Mini Program

1. Run to Mini Program via HBuilderX:
   - Click "Run" → "Run to Mini Program Simulator" → "WeChat DevTools"
2. Open the generated project in WeChat DevTools

### Build

#### H5 Production Build

Via HBuilderX: "Release" → "Website-H5"

#### WeChat Mini Program Build

Via HBuilderX: "Release" → "Mini Program-WeChat"

## Configuration

- `manifest.json` - App configuration, platform-specific settings
- `pages.json` - Page routing and navigation configuration
- `platformConfig.json` - Platform-specific configurations

## Documentation

For uploading completed Android APKs to S3 and publishing `latest.json`, see the [APK publishing guide (Chinese)](docs/engineering/android-apk-distribution-s3.md), including setup, credentials, local files/download links, verification, and troubleshooting.

Additional documentation can be found in the [docs](./docs) directory.

## License

This project is licensed under the [Apache License 2.0](./LICENSE).
