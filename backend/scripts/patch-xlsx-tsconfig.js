import fs from 'node:fs';
import path from 'node:path';

const tsconfigPath = path.resolve('node_modules/xlsx/types/tsconfig.json');

if (!fs.existsSync(tsconfigPath)) {
    process.exit(0);
}

const config = JSON.parse(fs.readFileSync(tsconfigPath, 'utf8'));
config.compilerOptions ??= {};

if (config.compilerOptions.ignoreDeprecations !== '6.0') {
    config.compilerOptions.ignoreDeprecations = '6.0';
    fs.writeFileSync(tsconfigPath, `${JSON.stringify(config, null, 4)}\n`);
}
