# Contributing to Showrun

Thanks for helping! Showrun records demos of apps, performed by a person or an AI agent, and makes them look edited. Ideas, bug reports and pull requests are all welcome.

## Before you begin

- Keep a pull request to one thing. A problem in one part then doesn't hold up another.
- Try your change in the running app. A screenshot or a short video of it helps a lot.
- Read the [contribution terms](#contribution-terms). They are short.

## Submit a pull request

1. Fork the repository, clone your fork and create a branch. [Develop](./README.md#develop) shows how to run the app.
2. Make your change and run the checks:

   ```sh
   npx tsc --noEmit
   npm run lint
   npx vitest --run
   ```

3. Open a pull request. Say what changed, why, and how you tested it. Link related issues.

## Report a bug or ask for a feature

Use [GitHub Issues](https://github.com/1mos-droid/showrun/issues). For a bug, include your Showrun version, your operating system and the steps that cause it. On Linux, also name your desktop, such as GNOME or Hyprland.

## Contribution terms

Showrun is licensed under the [GNU AGPLv3](./LICENSE.md), and contributions come in under the same licence. Nobody gets extra rights to them, including the project owner.

When you open a pull request, you confirm that:

- You give your contribution under the GNU AGPLv3. You keep your copyright.
- You wrote it, or you have the right to give it under this licence. If your employer owns what you write, that includes your employer's permission.
- You name any code, images, sounds or fonts made by others, with their licences.

Showrun is built on [Recordly](https://github.com/webadderallorg/Recordly) and [OpenScreen](https://github.com/siddharthvaddem/openscreen). Keep their copyright and licence notices in place.
