#!/usr/bin/env node

/**
 * CSS Lint Guard - Task 1 requirement (IMPROVED VERSION)
 * 
 * Checks for:
 * 1. Undefined CSS variables (scans all CSS files for definitions)
 * 2. Literal z-index values (should use tokens)
 * 3. Literal 821px breakpoint (should use 743px token)
 * 
 * Exit code 0: all checks pass
 * Exit code 1: violations found
 */

import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const projectRoot = path.resolve(__dirname, '..');

// Allowlist for JS-set CSS properties (from Task 1 spec)
const JS_SET_PROPERTIES = new Set([
  '--chart-bg',
  '--plot-tools-width',
  '--c1',
  '--c2',
  '--c3',
  '--lg-top',
  '--move-x',
  '--move-y',
  '--sbw',
  '--y'
]);

class CSSLinter {
  constructor() {
    this.errors = [];
    this.warnings = [];
    this.definedVars = new Set();
    this.registeredFiles = new Set();
    this.allCSSFiles = [];
  }

  /**
   * Find all CSS files in src/ directory
   */
  findAllCSSFiles() {
    const cssFiles = [];
    
    const walk = (dir) => {
      const files = fs.readdirSync(dir);
      
      for (const file of files) {
        const fullPath = path.join(dir, file);
        const stat = fs.statSync(fullPath);
        
        if (stat.isDirectory()) {
          walk(fullPath);
        } else if (file.endsWith('.css')) {
          cssFiles.push(fullPath);
        }
      }
    };

    walk(path.join(projectRoot, 'src'));
    return cssFiles;
  }

  /**
   * Load all CSS variable definitions from ALL CSS files
   */
  loadDefinedVars() {
    for (const filePath of this.allCSSFiles) {
      const content = fs.readFileSync(filePath, 'utf8');
      
      // Match CSS variable definitions: --var-name: value;
      // This catches both :root and scoped definitions
      const varDefRegex = /--([\w-]+)\s*:/g;
      let match;
      
      while ((match = varDefRegex.exec(content)) !== null) {
        this.definedVars.add(`--${match[1]}`);
      }
    }

    console.log(`✓ Loaded ${this.definedVars.size} CSS variable definitions from all CSS files`);
  }

  /**
   * Load registered CSS files from manifest.mjs
   */
  loadRegisteredFiles() {
    const manifestPath = path.join(projectRoot, 'scripts/manifest.mjs');
    
    if (!fs.existsSync(manifestPath)) {
      this.errors.push('scripts/manifest.mjs not found');
      return;
    }

    const content = fs.readFileSync(manifestPath, 'utf8');
    
    // Extract CSS file paths from manifest
    const cssPathRegex = /['"]([^'"]+\.css)['"]/g;
    let match;
    
    while ((match = cssPathRegex.exec(content)) !== null) {
      let cssPath = match[1];
      // Normalize: add src/ prefix if missing
      if (!cssPath.startsWith('src/')) {
        cssPath = 'src/' + cssPath;
      }
      this.registeredFiles.add(cssPath);
    }

    console.log(`✓ Loaded ${this.registeredFiles.size} registered CSS files from manifest`);
  }

  /**
   * Check a single CSS file for violations
   */
  checkFile(filePath) {
    const relativePath = path.relative(projectRoot, filePath);
    const content = fs.readFileSync(filePath, 'utf8');
    const lines = content.split('\n');

    // Check 1: Undefined CSS variables
    const varUsageRegex = /var\((--[\w-]+)/g;
    let match;
    
    while ((match = varUsageRegex.exec(content)) !== null) {
      const varName = match[1];
      
      // Skip if in allowlist or defined
      if (JS_SET_PROPERTIES.has(varName) || this.definedVars.has(varName)) {
        continue;
      }

      // Find line number
      const position = match.index;
      const lineNumber = content.substring(0, position).split('\n').length;
      
      this.errors.push({
        file: relativePath,
        line: lineNumber,
        type: 'undefined-var',
        message: `Undefined CSS variable: ${varName}`,
        code: lines[lineNumber - 1]?.trim()
      });
    }

    // Check 2: Literal z-index values (not in comments)
    const zIndexRegex = /(?<!\/\/.*)(?<!\/\*.*)\bz-index\s*:\s*(-?\d+)/g;
    
    while ((match = zIndexRegex.exec(content)) !== null) {
      const position = match.index;
      const lineNumber = content.substring(0, position).split('\n').length;
      const lineContent = lines[lineNumber - 1];
      
      // Skip if it's in a comment
      if (lineContent.includes('/*') || lineContent.trim().startsWith('//')) {
        continue;
      }

      this.errors.push({
        file: relativePath,
        line: lineNumber,
        type: 'literal-z-index',
        message: `Literal z-index value: ${match[1]} (use token instead)`,
        code: lineContent.trim()
      });
    }

    // Check 3: Literal 821px breakpoint
    const literal821Regex = /\b821px\b/g;
    
    while ((match = literal821Regex.exec(content)) !== null) {
      const position = match.index;
      const lineNumber = content.substring(0, position).split('\n').length;
      
      this.errors.push({
        file: relativePath,
        line: lineNumber,
        type: 'literal-821px',
        message: 'Literal 821px breakpoint (should use 743px token)',
        code: lines[lineNumber - 1]?.trim()
      });
    }
  }

  /**
   * Run all checks
   */
  async run() {
    console.log('🔍 CSS Lint Guard - Starting checks...\n');

    // Find all CSS files first
    this.allCSSFiles = this.findAllCSSFiles();
    console.log(`📁 Found ${this.allCSSFiles.length} CSS files in src/\n`);

    // Load definitions from all files
    this.loadDefinedVars();
    this.loadRegisteredFiles();
    console.log('');

    // Check all CSS files
    for (const filePath of this.allCSSFiles) {
      this.checkFile(filePath);
    }

    // Report results
    this.report();

    // Exit with appropriate code
    return this.errors.length === 0 ? 0 : 1;
  }

  /**
   * Print report
   */
  report() {
    console.log('═'.repeat(80));
    console.log('CSS LINT RESULTS');
    console.log('═'.repeat(80));

    if (this.warnings.length > 0) {
      console.log('\n⚠️  WARNINGS:\n');
      for (const warning of this.warnings) {
        console.log(`  ${warning}`);
      }
    }

    if (this.errors.length === 0) {
      console.log('\n✅ All checks passed! No violations found.\n');
      return;
    }

    console.log(`\n❌ Found ${this.errors.length} violation(s):\n`);

    // Group errors by type
    const byType = {};
    for (const error of this.errors) {
      if (!byType[error.type]) {
        byType[error.type] = [];
      }
      byType[error.type].push(error);
    }

    // Report each type
    for (const [type, errors] of Object.entries(byType)) {
      console.log(`\n${type.toUpperCase().replace(/-/g, ' ')} (${errors.length}):`);
      console.log('─'.repeat(80));

      // Show first 10 of each type
      const displayErrors = errors.slice(0, 10);
      for (const error of displayErrors) {
        console.log(`\n  ${error.file}:${error.line}`);
        console.log(`  ${error.message}`);
        if (error.code) {
          console.log(`  ${error.code}`);
        }
      }

      if (errors.length > 10) {
        console.log(`\n  ... and ${errors.length - 10} more`);
      }
    }

    console.log('\n' + '═'.repeat(80));
    console.log(`Total violations: ${this.errors.length}`);
    console.log('═'.repeat(80) + '\n');
  }
}

// Run if called directly
if (import.meta.url === `file://${process.argv[1]}`) {
  const linter = new CSSLinter();
  linter.run().then(exitCode => {
    process.exit(exitCode);
  }).catch(err => {
    console.error('Fatal error:', err);
    process.exit(2);
  });
}

export { CSSLinter };
