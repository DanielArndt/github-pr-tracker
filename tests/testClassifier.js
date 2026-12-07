// SPDX-FileCopyrightText: 2026 Daniel Arndt <dan@arndt.ca>
// SPDX-License-Identifier: GPL-2.0-or-later

import { PRItem, CATEGORIES, CATEGORY_METADATA } from '../src/models/prItem.js';
import { RepoFilter } from '../src/models/repoFilter.js';

let passed = 0;
let failed = 0;

function assert(condition, testName) {
    if (condition) {
        console.log(`  ✓ PASS: ${testName}`);
        passed++;
    } else {
        console.error(`  ✗ FAIL: ${testName}`);
        failed++;
    }
}

function assertEqual(actual, expected, testName) {
    const actualStr = JSON.stringify(actual);
    const expectedStr = JSON.stringify(expected);
    if (actualStr === expectedStr) {
        console.log(`  ✓ PASS: ${testName}`);
        passed++;
    } else {
        console.error(`  ✗ FAIL: ${testName}\n    Expected: ${expectedStr}\n    Actual:   ${actualStr}`);
        failed++;
    }
}

console.log('--- Testing PR Classification & Reasons ---');

const viewerLogin = 'alice';

// Base mock PR template
function makePR(overrides = {}) {
    return {
        id: 'PR_1',
        number: 101,
        title: 'Feature implementation',
        url: 'https://github.com/org/repo/pull/101',
        isDraft: false,
        mergeable: 'MERGEABLE',
        reviewDecision: null,
        updatedAt: '2026-09-25T10:00:00Z',
        createdAt: '2026-09-20T10:00:00Z',
        repository: {
            nameWithOwner: 'canonical/multipass',
            isArchived: false,
            isFork: false,
        },
        author: {
            login: 'alice',
        },
        assignees: { nodes: [] },
        reviewRequests: { nodes: [] },
        latestReviews: { nodes: [] },
        reviewThreads: { nodes: [] },
        mergeStateStatus: 'CLEAN',
        baseRef: { name: 'main', branchProtectionRule: null },
        statusCheckRollup: {
            state: 'SUCCESS',
            contexts: { nodes: [] },
        },
        ...overrides,
    };
}

// 1. Draft PR
{
    const pr = new PRItem(makePR({ isDraft: true }), viewerLogin);
    assertEqual(pr.category, CATEGORIES.DRAFT, 'Draft PR categorized as DRAFT');
    assertEqual(pr.reasons, ['Draft'], 'Draft PR reason is Draft');
}

// 2. Action Required: Changes Requested via reviewDecision
{
    const pr = new PRItem(makePR({ reviewDecision: 'CHANGES_REQUESTED' }), viewerLogin);
    assertEqual(pr.category, CATEGORIES.ACTION_REQUIRED, 'Changes requested categorized as ACTION_REQUIRED');
    assert(pr.reasons.includes('Changes Requested'), 'Reason includes Changes Requested');
}

// 2b. Re-requested review after Changes Requested waits for new review
{
    const pr = new PRItem(makePR({
        reviewDecision: 'CHANGES_REQUESTED',
        latestReviews: { nodes: [] },
        reviewRequests: {
            nodes: [{ requestedReviewer: { __typename: 'User', login: 'bob' } }],
        },
    }), viewerLogin);
    assertEqual(pr.category, CATEGORIES.WAITING_REVIEW, 'Re-requested PR after changes requested categorized as WAITING_REVIEW');
    assertEqual(pr.reasons, ['Awaiting Review'], 'Re-requested PR reason is Awaiting Review');

    const prSameReviewer = new PRItem(makePR({
        reviewDecision: 'CHANGES_REQUESTED',
        latestReviews: {
            nodes: [{ author: { login: 'bob' }, state: 'CHANGES_REQUESTED' }],
        },
        reviewRequests: {
            nodes: [{ requestedReviewer: { __typename: 'User', login: 'bob' } }],
        },
    }), viewerLogin);
    assertEqual(prSameReviewer.category, CATEGORIES.WAITING_REVIEW, 'Re-requested reviewer in latestReviews is also WAITING_REVIEW');
    assertEqual(prSameReviewer.reasons, ['Awaiting Review'], 'Re-requested reviewer in latestReviews reason is Awaiting Review');

    const prOtherBlocker = new PRItem(makePR({
        reviewDecision: 'CHANGES_REQUESTED',
        latestReviews: {
            nodes: [
                { author: { login: 'carol' }, state: 'CHANGES_REQUESTED' },
            ],
        },
        reviewRequests: {
            nodes: [{ requestedReviewer: { __typename: 'User', login: 'bob' } }],
        },
    }), viewerLogin);
    assertEqual(prOtherBlocker.category, CATEGORIES.ACTION_REQUIRED, 'Unaddressed CHANGES_REQUESTED from another reviewer stays ACTION_REQUIRED');
    assert(prOtherBlocker.reasons.includes('Changes Requested'), 'Reason includes Changes Requested when another reviewer still blocks');
}

// Helpers for CI check fixtures shaped like the GraphQL query results
function checkRun(name, conclusion, status = 'COMPLETED') {
    return { __typename: 'CheckRun', name, conclusion, status };
}

function statusContext(context, state) {
    return { __typename: 'StatusContext', context, state };
}

function checkSuite(conclusion, status = 'COMPLETED') {
    return { status, conclusion };
}

function commitNode(signature = null) {
    return {
        commit: {
            oid: 'abcd123',
            signature,
        },
    };
}

function withChecks({ rollupState, contexts, required = null, mergeStateStatus, ...rest }) {
    return makePR({
        statusCheckRollup: { state: rollupState, contexts: { nodes: contexts } },
        baseRef: {
            name: 'main',
            branchProtectionRule: required ? { requiredStatusCheckContexts: required } : null,
        },
        mergeStateStatus,
        ...rest,
    });
}

// Drafts retain their category while exposing failing required checks
{
    for (const assigned of [false, true]) {
        for (const ctx of [checkRun('unit-tests', 'FAILURE'), statusContext('unit-tests', 'ERROR')]) {
            const pr = new PRItem(withChecks({
                isDraft: true,
                author: { login: assigned ? 'bob' : viewerLogin },
                assignees: { nodes: assigned ? [{ login: viewerLogin }] : [] },
                rollupState: 'FAILURE',
                required: ['unit-tests'],
                mergeStateStatus: 'DRAFT',
                contexts: [ctx],
            }), viewerLogin);
            const label = `${assigned ? 'Assigned' : 'Authored'} draft with failing ${ctx.__typename}`;
            assertEqual(pr.category, CATEGORIES.DRAFT, `${label} stays in DRAFT`);
            assertEqual(pr.reasons, assigned ? ['Draft', 'CI Failed', 'Assigned'] : ['Draft', 'CI Failed'], `${label} has CI Failed badge`);
        }
    }
}

// Drafts expose pending required checks without changing category
{
    for (const assigned of [false, true]) {
        for (const contexts of [
            [],
            [checkRun('unit-tests', null, 'QUEUED')],
            [checkRun('unit-tests', null, 'IN_PROGRESS')],
            [statusContext('unit-tests', 'PENDING')],
        ]) {
            const pr = new PRItem(withChecks({
                isDraft: true,
                author: { login: assigned ? 'bob' : viewerLogin },
                assignees: { nodes: assigned ? [{ login: viewerLogin }] : [] },
                rollupState: 'PENDING',
                required: ['unit-tests'],
                mergeStateStatus: 'DRAFT',
                contexts,
            }), viewerLogin);
            assertEqual(pr.category, CATEGORIES.DRAFT, 'Draft with pending required checks stays in DRAFT');
            assertEqual(pr.reasons, assigned ? ['Draft', 'Pending Checks', 'Assigned'] : ['Draft', 'Pending Checks'], 'Draft with pending required checks has Pending Checks badge');
        }
    }
}

// Passing, pending, missing and optional checks do not add a failure badge to drafts
{
    for (const contexts of [
        [],
        [checkRun('unit-tests', 'SUCCESS')],
        [checkRun('unit-tests', null, 'IN_PROGRESS')],
        [checkRun('unit-tests', 'SUCCESS'), checkRun('optional-linter', 'FAILURE')],
    ]) {
        const pr = new PRItem(withChecks({
            isDraft: true,
            rollupState: 'FAILURE',
            required: ['unit-tests'],
            mergeStateStatus: 'DRAFT',
            contexts,
        }), viewerLogin);
        assertEqual(pr.category, CATEGORIES.DRAFT, 'Draft without required check failure stays in DRAFT');
        assert(!pr.reasons.includes('CI Failed'), 'Draft without required check failure has no CI Failed badge');
        if (contexts.some(ctx => ctx.conclusion === 'SUCCESS')) {
            assertEqual(pr.reasons, ['Draft'], 'Draft with passing required checks has no Pending Checks badge');
        }
    }
}

// Drafts expose merge conflicts for authored and assigned PRs
{
    for (const assigned of [false, true]) {
        const pr = new PRItem(makePR({
            isDraft: true,
            mergeable: 'CONFLICTING',
            author: { login: assigned ? 'bob' : viewerLogin },
            assignees: { nodes: assigned ? [{ login: viewerLogin }] : [] },
        }), viewerLogin);
        assertEqual(pr.category, CATEGORIES.DRAFT, 'Conflicting draft stays in DRAFT');
        assertEqual(pr.reasons, assigned ? ['Draft', 'Conflicts', 'Assigned'] : ['Draft', 'Conflicts'], 'Conflicting draft has Conflicts badge');
    }
}

// Drafts explain workflows awaiting approval, even before a rollup exists
{
    for (const assigned of [false, true]) {
        for (const workflow of [
            { statusCheckRollup: null, headCommit: { nodes: [{ commit: { checkSuites: { nodes: [checkSuite('ACTION_REQUIRED')] } } }] } },
            { statusCheckRollup: { state: 'PENDING', contexts: { nodes: [checkRun('tests', null, 'WAITING')] } } },
        ]) {
            const pr = new PRItem(makePR({
                isDraft: true,
                mergeStateStatus: 'DRAFT',
                author: { login: assigned ? 'bob' : viewerLogin },
                assignees: { nodes: assigned ? [{ login: viewerLogin }] : [] },
                ...workflow,
            }), viewerLogin);
            assertEqual(pr.category, CATEGORIES.DRAFT, 'Draft awaiting workflow approval stays in DRAFT');
            assertEqual(
                pr.reasons,
                assigned ? ['Draft', 'Pending Checks', 'Awaiting Workflow Approval', 'Assigned'] : ['Draft', 'Pending Checks', 'Awaiting Workflow Approval'],
                'Draft explains pending workflow approval'
            );
        }
    }
}

// Drafts expose unsigned or invalid signatures only when signatures are required
{
    for (const assigned of [false, true]) {
        for (const baseRef of [
            { branchProtectionRule: { requiresCommitSignatures: true } },
            { branchProtectionRule: null, rules: { nodes: [{ type: 'REQUIRED_SIGNATURES' }] } },
        ]) {
            for (const signature of [null, { isValid: false }]) {
                const pr = new PRItem(makePR({
                    isDraft: true,
                    mergeStateStatus: 'DRAFT',
                    author: { login: assigned ? 'bob' : viewerLogin },
                    assignees: { nodes: assigned ? [{ login: viewerLogin }] : [] },
                    baseRef,
                    commits: { nodes: [commitNode({ isValid: true }), commitNode(signature)] },
                }), viewerLogin);
                assertEqual(pr.category, CATEGORIES.DRAFT, 'Draft with required signature issue stays in DRAFT');
                assertEqual(pr.reasons, assigned ? ['Draft', 'Unsigned Commits', 'Assigned'] : ['Draft', 'Unsigned Commits'], 'Draft exposes required signature issue');
            }
        }
    }
    for (const overrides of [
        { baseRef: { branchProtectionRule: { requiresCommitSignatures: false }, rules: { nodes: [] } }, commits: { nodes: [commitNode(null)] } },
        { baseRef: { branchProtectionRule: { requiresCommitSignatures: true } }, commits: { nodes: [commitNode({ isValid: true })] } },
        { baseRef: { branchProtectionRule: { requiresCommitSignatures: true } }, commits: { nodes: [] } },
    ]) {
        const pr = new PRItem(makePR({ isDraft: true, mergeStateStatus: 'DRAFT', ...overrides }), viewerLogin);
        assertEqual(pr.reasons, ['Draft'], 'Draft without required signature issue has no Unsigned Commits badge');
    }
}

// 3. Action Required: Failing required CI check (branch protection lists it)
{
    const pr = new PRItem(withChecks({
        rollupState: 'FAILURE',
        required: ['unit-tests'],
        mergeStateStatus: 'BLOCKED',
        contexts: [checkRun('unit-tests', 'FAILURE')],
    }), viewerLogin);
    assertEqual(pr.category, CATEGORIES.ACTION_REQUIRED, 'Failing required check categorized as ACTION_REQUIRED');
    assert(pr.reasons.includes('CI Failed'), 'Reason includes CI Failed');
}

// 3b. Failing required legacy status context
{
    const pr = new PRItem(withChecks({
        rollupState: 'ERROR',
        required: ['ci/jenkins'],
        mergeStateStatus: 'BLOCKED',
        contexts: [statusContext('ci/jenkins', 'ERROR')],
    }), viewerLogin);
    assert(pr.reasons.includes('CI Failed'), 'Erroring required status context triggers CI Failed');
}

// 3c. Required check timed out or was cancelled
{
    for (const conclusion of ['TIMED_OUT', 'CANCELLED', 'ACTION_REQUIRED']) {
        const pr = new PRItem(withChecks({
            rollupState: 'FAILURE',
            required: ['unit-tests'],
            mergeStateStatus: 'BLOCKED',
            contexts: [checkRun('unit-tests', conclusion)],
        }), viewerLogin);
        assert(pr.reasons.includes('CI Failed'), `Required check with ${conclusion} triggers CI Failed`);
    }
}

// 3d. No branch protection info (e.g. not visible to viewer): BLOCKED + failing rollup
{
    const pr = new PRItem(withChecks({
        rollupState: 'FAILURE',
        mergeStateStatus: 'BLOCKED',
        contexts: [checkRun('unit-tests', 'FAILURE')],
    }), viewerLogin);
    assert(pr.reasons.includes('CI Failed'), 'BLOCKED with failing check triggers CI Failed without protection info');
}

// 3e. Failing nested check run under a required reusable workflow context
{
    const pr = new PRItem(withChecks({
        rollupState: 'FAILURE',
        required: ['CI / Unit Tests', 'CI / Linting / Lint', 'CI / Integration Tests'],
        mergeStateStatus: 'BEHIND',
        reviewDecision: 'APPROVED',
        contexts: [
            checkRun('CI / Linting / Lint', 'SUCCESS'),
            checkRun('CI / Unit Tests / Unit Tests', 'SUCCESS'),
            checkRun('CI / Integration Tests / Build charm / build', 'SUCCESS'),
            checkRun('CI / Integration Tests / Integration Tests (microk8s)', 'FAILURE'),
        ],
    }), viewerLogin);
    assertEqual(pr.category, CATEGORIES.ACTION_REQUIRED, 'Failing reusable workflow sub-job categorized as ACTION_REQUIRED');
    assert(pr.reasons.includes('CI Failed'), 'Failing reusable workflow sub-job triggers CI Failed');
}

// 3f. Draft with failing nested check run under a required reusable workflow context
{
    const pr = new PRItem(withChecks({
        isDraft: true,
        rollupState: 'FAILURE',
        required: ['CI / Integration Tests'],
        mergeStateStatus: 'DRAFT',
        contexts: [checkRun('CI / Integration Tests / Integration Tests (microk8s)', 'FAILURE')],
    }), viewerLogin);
    assertEqual(pr.category, CATEGORIES.DRAFT, 'Draft with failing reusable workflow sub-job stays in DRAFT');
    assertEqual(pr.reasons, ['Draft', 'CI Failed'], 'Draft with failing reusable workflow sub-job has CI Failed badge');
}

// 3g. Passing nested check runs without exact required context match stay pending, not ready to merge
{
    const pr = new PRItem(withChecks({
        rollupState: 'SUCCESS',
        required: ['CI / Unit Tests'],
        mergeStateStatus: 'BLOCKED',
        reviewDecision: 'APPROVED',
        contexts: [checkRun('CI / Unit Tests / Unit Tests', 'SUCCESS')],
    }), viewerLogin);
    assertEqual(pr.category, CATEGORIES.PENDING_CHECKS, 'Missing exact required context stays PENDING_CHECKS even when sub-job passes');
}

// 3h. Prefix without " / " separator does not match required context
{
    const pr = new PRItem(withChecks({
        rollupState: 'FAILURE',
        required: ['CI / Integration Tests'],
        mergeStateStatus: 'UNSTABLE',
        contexts: [
            checkRun('CI / Integration Tests', 'SUCCESS'),
            checkRun('CI / Integration Tests-optional', 'FAILURE'),
        ],
    }), viewerLogin);
    assert(!pr.reasons.includes('CI Failed'), 'Prefix without " / " separator does not trigger CI Failed');
}

// 4. Failing OPTIONAL CI check should NOT trigger CI Failed
{
    const pr = new PRItem(withChecks({
        rollupState: 'FAILURE',
        required: ['unit-tests'],
        mergeStateStatus: 'UNSTABLE',
        contexts: [
            checkRun('unit-tests', 'SUCCESS'),
            checkRun('optional-linter', 'FAILURE'),
        ],
    }), viewerLogin);
    assert(!pr.reasons.includes('CI Failed'), 'Optional failing check does not trigger CI Failed');
}

// 4b. Optional failure without protection info: UNSTABLE means only optional checks failed
{
    const pr = new PRItem(withChecks({
        rollupState: 'FAILURE',
        mergeStateStatus: 'UNSTABLE',
        reviewDecision: 'APPROVED',
        contexts: [checkRun('optional-linter', 'FAILURE')],
    }), viewerLogin);
    assert(!pr.reasons.includes('CI Failed'), 'UNSTABLE optional failure does not trigger CI Failed');
    assertEqual(pr.category, CATEGORIES.READY_TO_MERGE, 'Approved PR with only optional failures is READY_TO_MERGE');
}

// Required checks take precedence over an outstanding review
{
    const pr = new PRItem(withChecks({
        rollupState: 'PENDING',
        required: ['unit-tests', 'integration'],
        mergeStateStatus: 'BLOCKED',
        reviewDecision: 'REVIEW_REQUIRED',
        contexts: [
            checkRun('unit-tests', 'SUCCESS'),
            checkRun('integration', null, 'IN_PROGRESS'),
        ],
    }), viewerLogin);
    assertEqual(pr.category, CATEGORIES.PENDING_CHECKS, 'Running required check takes precedence over outstanding review');
    assertEqual(pr.reasons, ['Pending Checks', 'Awaiting Review'], 'Both pending checks and outstanding review have reason pills');
}

// Required checks that have not reported must not be hidden by a successful or absent rollup
{
    for (const statusCheckRollup of [null, { state: 'SUCCESS', contexts: { nodes: [checkRun('unit-tests', 'SUCCESS')] } }]) {
        for (const reviewDecision of ['REVIEW_REQUIRED', 'APPROVED']) {
            const pr = new PRItem(makePR({
                mergeStateStatus: 'BLOCKED',
                reviewDecision,
                statusCheckRollup,
                baseRef: { branchProtectionRule: { requiredStatusCheckContexts: ['unit-tests', 'integration'] } },
            }), viewerLogin);
            assertEqual(pr.category, CATEGORIES.PENDING_CHECKS, `Missing required checks with ${statusCheckRollup?.state || 'null'} rollup and ${reviewDecision} stay pending`);
        }
    }
}

// Pending legacy checks and missing checks use the same precedence for assigned PRs
{
    for (const contexts of [[], [statusContext('ci/jenkins', 'PENDING')]]) {
        const pr = new PRItem(withChecks({
            author: { login: 'bob' },
            assignees: { nodes: [{ login: viewerLogin }] },
            reviewDecision: 'REVIEW_REQUIRED',
            rollupState: 'PENDING',
            mergeStateStatus: 'BLOCKED',
            required: ['ci/jenkins'],
            contexts,
        }), viewerLogin);
        assertEqual(pr.category, CATEGORIES.PENDING_CHECKS, 'Assigned PR with pending or missing legacy check stays pending');
        assertEqual(pr.reasons, ['Pending Checks', 'Awaiting Review', 'Assigned'], 'Assigned PR keeps both waiting reason pills');
    }
}

// Optional checks do not hide outstanding reviews once required checks pass
{
    const pr = new PRItem(withChecks({
        rollupState: 'PENDING',
        required: ['unit-tests'],
        mergeStateStatus: 'BLOCKED',
        reviewDecision: 'REVIEW_REQUIRED',
        contexts: [checkRun('unit-tests', 'SUCCESS'), checkRun('optional-slow', null, 'IN_PROGRESS')],
    }), viewerLogin);
    assertEqual(pr.category, CATEGORIES.WAITING_REVIEW, 'Only optional checks pending leaves PR waiting for review');
    assertEqual(pr.reasons, ['Awaiting Review'], 'Passing required checks remove Pending Checks pill');
}

// 4c. Approved but a required check is still running: moves to PENDING_CHECKS
{
    const pr = new PRItem(withChecks({
        rollupState: 'PENDING',
        required: ['unit-tests'],
        mergeStateStatus: 'BLOCKED',
        reviewDecision: 'APPROVED',
        contexts: [checkRun('unit-tests', null, 'IN_PROGRESS')],
    }), viewerLogin);
    assert(!pr.reasons.includes('CI Failed'), 'Running required check does not trigger CI Failed');
    assertEqual(pr.category, CATEGORIES.PENDING_CHECKS, 'Approved PR with running required check is PENDING_CHECKS');
    assertEqual(pr.reasons, ['Pending Checks', 'Approved'], 'Reasons include Pending Checks and Approved');
}

// 4d. Approved but a required check has not reported yet
{
    const pr = new PRItem(withChecks({
        rollupState: 'PENDING',
        required: ['unit-tests', 'integration'],
        mergeStateStatus: 'BLOCKED',
        reviewDecision: 'APPROVED',
        contexts: [checkRun('unit-tests', 'SUCCESS')],
    }), viewerLogin);
    assertEqual(pr.category, CATEGORIES.PENDING_CHECKS, 'Missing required check puts approved PR in PENDING_CHECKS');
    assertEqual(pr.reasons, ['Pending Checks', 'Approved'], 'Reasons include Pending Checks and Approved');
}

// 4e. Approved with all required checks passing (neutral counts as passing)
{
    const pr = new PRItem(withChecks({
        rollupState: 'PENDING',
        required: ['unit-tests', 'ci/jenkins', 'lint'],
        mergeStateStatus: 'BLOCKED',
        reviewDecision: 'APPROVED',
        contexts: [
            checkRun('unit-tests', 'SUCCESS'),
            checkRun('lint', 'NEUTRAL'),
            statusContext('ci/jenkins', 'SUCCESS'),
            checkRun('optional-slow', null, 'IN_PROGRESS'),
        ],
    }), viewerLogin);
    assertEqual(pr.category, CATEGORIES.READY_TO_MERGE, 'Passing required checks allow READY_TO_MERGE');
}

// 4f. No checks configured at all
{
    const pr = new PRItem(makePR({
        reviewDecision: 'APPROVED',
        statusCheckRollup: null,
    }), viewerLogin);
    assertEqual(pr.category, CATEGORIES.READY_TO_MERGE, 'Approved PR without any checks is READY_TO_MERGE');
}

// 4g. Null check nodes (partial GraphQL responses) are ignored
{
    const pr = new PRItem(withChecks({
        rollupState: 'FAILURE',
        required: ['unit-tests'],
        mergeStateStatus: 'BLOCKED',
        contexts: [null, checkRun('unit-tests', 'FAILURE')],
    }), viewerLogin);
    assert(pr.reasons.includes('CI Failed'), 'Null check nodes do not break classification');
}

// 4h. Approved but workflow awaiting approval (checkSuite has ACTION_REQUIRED, rollup is null)
{
    const pr = new PRItem(makePR({
        reviewDecision: 'APPROVED',
        statusCheckRollup: null,
        mergeStateStatus: 'UNSTABLE',
        commits: {
            nodes: [{
                commit: {
                    checkSuites: {
                        nodes: [checkSuite('ACTION_REQUIRED')],
                    },
                },
            }],
        },
    }), viewerLogin);
    assertEqual(pr.category, CATEGORIES.PENDING_CHECKS, 'Approved PR awaiting workflow approval is PENDING_CHECKS');
    assert(pr.reasons.includes('Awaiting Workflow Approval'), 'Reason includes Awaiting Workflow Approval');
    assert(pr.reasons.includes('Approved'), 'Reason includes Approved');
}

// 4i. Approved but check run awaiting approval (conclusion: ACTION_REQUIRED)
{
    const pr = new PRItem(withChecks({
        rollupState: 'PENDING',
        mergeStateStatus: 'BLOCKED',
        reviewDecision: 'APPROVED',
        contexts: [checkRun('e2e-tests', 'ACTION_REQUIRED')],
    }), viewerLogin);
    assertEqual(pr.category, CATEGORIES.PENDING_CHECKS, 'Check run with ACTION_REQUIRED keeps PR in PENDING_CHECKS');
    assert(pr.reasons.includes('Awaiting Workflow Approval'), 'Reason includes Awaiting Workflow Approval');
    assert(pr.reasons.includes('Approved'), 'Reason includes Approved');
}

// 4j. Unapproved PR awaiting workflow approval
{
    const pr = new PRItem(makePR({
        reviewDecision: null,
        statusCheckRollup: null,
        mergeStateStatus: 'UNSTABLE',
        commits: {
            nodes: [{
                commit: {
                    checkSuites: {
                        nodes: [checkSuite('ACTION_REQUIRED')],
                    },
                },
            }],
        },
    }), viewerLogin);
    assertEqual(pr.category, CATEGORIES.PENDING_CHECKS, 'Unapproved PR awaiting workflow approval is PENDING_CHECKS');
    assertEqual(pr.reasons, ['Pending Checks', 'Awaiting Review', 'Awaiting Workflow Approval'], 'Reasons include pending checks, review and workflow approval');
}

// 4k. Approved PR with null statusCheckRollup but pending check suites
{
    const pr = new PRItem(makePR({
        reviewDecision: 'APPROVED',
        statusCheckRollup: null,
        mergeStateStatus: 'UNSTABLE',
        commits: {
            nodes: [{
                commit: {
                    checkSuites: {
                        nodes: [checkSuite(null, 'QUEUED')],
                    },
                },
            }],
        },
    }), viewerLogin);
    assertEqual(pr.category, CATEGORIES.PENDING_CHECKS, 'PR with queued check suites and null rollup is PENDING_CHECKS');
    assertEqual(pr.reasons, ['Pending Checks', 'Approved'], 'Reasons include Pending Checks and Approved');
}

// 4l. Null rollup with check suites that never report, but GitHub says CLEAN
{
    const pr = new PRItem(makePR({
        reviewDecision: 'APPROVED',
        statusCheckRollup: null,
        mergeStateStatus: 'CLEAN',
        commits: {
            nodes: [{
                commit: {
                    checkSuites: {
                        nodes: [checkSuite(null, 'QUEUED'), checkSuite(null, 'QUEUED')],
                    },
                },
            }],
        },
    }), viewerLogin);
    assertEqual(pr.category, CATEGORIES.READY_TO_MERGE, 'CLEAN PR with stale queued check suites is READY_TO_MERGE');
}

// 4m. Null rollup with stale queued check suites when branch protection explicitly requires no checks
{
    const pr = new PRItem(makePR({
        reviewDecision: 'REVIEW_REQUIRED',
        statusCheckRollup: null,
        mergeStateStatus: 'BLOCKED',
        baseRef: {
            name: 'main',
            branchProtectionRule: { requiredStatusCheckContexts: [] },
        },
        headCommit: {
            nodes: [{
                commit: {
                    checkSuites: {
                        nodes: [checkSuite(null, 'QUEUED'), checkSuite(null, 'QUEUED')],
                    },
                },
            }],
        },
    }), viewerLogin);
    assertEqual(pr.category, CATEGORIES.WAITING_REVIEW, 'PR with zero required checks and stale queued check suites waits on review');
    assertEqual(pr.reasons, ['Awaiting Review'], 'PR with zero required checks has no Pending Checks pill');
}

// 5. Action Required: Merge Conflicts
{
    const pr = new PRItem(makePR({ mergeable: 'CONFLICTING' }), viewerLogin);
    assertEqual(pr.category, CATEGORIES.ACTION_REQUIRED, 'Merge conflicts categorized as ACTION_REQUIRED');
    assert(pr.reasons.includes('Conflicts'), 'Reason includes Conflicts');
}

// 6. Action Required: Unresolved Conversations
{
    const pr = new PRItem(makePR({
        reviewThreads: {
            nodes: [
                { isResolved: false },
                { isResolved: true },
            ],
        },
    }), viewerLogin);
    assertEqual(pr.category, CATEGORIES.ACTION_REQUIRED, 'Unresolved thread categorized as ACTION_REQUIRED');
    assert(pr.reasons.includes('Unresolved Comments'), 'Reason includes Unresolved Comments');
}

// 6b. Action Required: Unsigned Commits
{
    // 6b-1. Target branch requires signatures via branchProtectionRule
    const pr = new PRItem(makePR({
        reviewDecision: 'APPROVED',
        baseRef: {
            name: 'main',
            branchProtectionRule: { requiresCommitSignatures: true },
        },
        commits: {
            nodes: [commitNode(null)],
        },
    }), viewerLogin);
    assertEqual(pr.category, CATEGORIES.ACTION_REQUIRED, 'Unsigned commit with branchProtectionRule categorized as ACTION_REQUIRED');
    assert(pr.reasons.includes('Unsigned Commits'), 'Reason includes Unsigned Commits');

    // 6b-2. Target branch requires signatures via repository rulesets
    const prRules = new PRItem(makePR({
        reviewDecision: 'APPROVED',
        baseRef: {
            name: 'main',
            branchProtectionRule: null,
            rules: {
                nodes: [{ type: 'REQUIRED_SIGNATURES' }],
            },
        },
        commits: {
            nodes: [commitNode(null)],
        },
    }), viewerLogin);
    assertEqual(prRules.category, CATEGORIES.ACTION_REQUIRED, 'Unsigned commit with ruleset categorized as ACTION_REQUIRED');
    assert(prRules.reasons.includes('Unsigned Commits'), 'Reason includes Unsigned Commits');

    // 6b-3. Invalid commit signature (isValid: false)
    const prInvalid = new PRItem(makePR({
        reviewDecision: 'APPROVED',
        baseRef: {
            name: 'main',
            branchProtectionRule: { requiresCommitSignatures: true },
        },
        commits: {
            nodes: [commitNode({ isValid: false, state: 'BAD_SIGNATURE' })],
        },
    }), viewerLogin);
    assertEqual(prInvalid.category, CATEGORIES.ACTION_REQUIRED, 'Invalid commit signature categorized as ACTION_REQUIRED');
    assert(prInvalid.reasons.includes('Unsigned Commits'), 'Reason includes Unsigned Commits');

    // 6b-4. Multiple commits where one is unsigned
    const prMixed = new PRItem(makePR({
        reviewDecision: 'APPROVED',
        baseRef: {
            name: 'main',
            rules: {
                nodes: [{ type: 'REQUIRED_SIGNATURES' }],
            },
        },
        commits: {
            nodes: [
                commitNode({ isValid: true, state: 'VALID' }),
                commitNode(null),
            ],
        },
    }), viewerLogin);
    assertEqual(prMixed.category, CATEGORIES.ACTION_REQUIRED, 'PR with any unsigned commit categorized as ACTION_REQUIRED');
    assert(prMixed.reasons.includes('Unsigned Commits'), 'Reason includes Unsigned Commits');

    // 6b-5. Target branch requires signatures, all commits signed -> READY_TO_MERGE
    const prSigned = new PRItem(makePR({
        reviewDecision: 'APPROVED',
        baseRef: {
            name: 'main',
            branchProtectionRule: { requiresCommitSignatures: true },
        },
        commits: {
            nodes: [
                commitNode({ isValid: true, state: 'VALID' }),
                commitNode({ isValid: true, state: 'VALID' }),
            ],
        },
    }), viewerLogin);
    assertEqual(prSigned.category, CATEGORIES.READY_TO_MERGE, 'All commits signed categorized as READY_TO_MERGE');
    assert(!prSigned.reasons.includes('Unsigned Commits'), 'Signed commits do not include Unsigned Commits');

    // 6b-6. Target branch does NOT require signatures, PR has unsigned commits -> READY_TO_MERGE
    const prNoReq = new PRItem(makePR({
        reviewDecision: 'APPROVED',
        baseRef: {
            name: 'main',
            branchProtectionRule: { requiresCommitSignatures: false },
            rules: { nodes: [] },
        },
        commits: {
            nodes: [commitNode(null)],
        },
    }), viewerLogin);
    assertEqual(prNoReq.category, CATEGORIES.READY_TO_MERGE, 'Unsigned commits without signature requirement allows READY_TO_MERGE');
    assert(!prNoReq.reasons.includes('Unsigned Commits'), 'Reason does not include Unsigned Commits when not required');

    // 6b-7. Fallback: No rule info, but BLOCKED with approved review and passing checks
    const prFallback = new PRItem(makePR({
        reviewDecision: 'APPROVED',
        mergeStateStatus: 'BLOCKED',
        baseRef: { name: 'main' },
        commits: {
            nodes: [commitNode(null)],
        },
    }), viewerLogin);
    assertEqual(prFallback.category, CATEGORIES.ACTION_REQUIRED, 'Fallback: BLOCKED approved PR with unsigned commit categorized as ACTION_REQUIRED');
    assert(prFallback.reasons.includes('Unsigned Commits'), 'Fallback includes Unsigned Commits');

    // 6b-8. Assigned PR with unsigned commits has Assigned tag
    const prAssigned = new PRItem(makePR({
        author: { login: 'bob' },
        assignees: { nodes: [{ login: viewerLogin }] },
        reviewDecision: 'APPROVED',
        baseRef: {
            name: 'main',
            branchProtectionRule: { requiresCommitSignatures: true },
        },
        commits: {
            nodes: [commitNode(null)],
        },
    }), viewerLogin);
    assertEqual(prAssigned.category, CATEGORIES.ACTION_REQUIRED, 'Assigned PR with unsigned commit categorized as ACTION_REQUIRED');
    assert(prAssigned.reasons.includes('Unsigned Commits'), 'Assigned PR reason includes Unsigned Commits');
    assert(prAssigned.reasons.includes('Assigned'), 'Assigned PR reason includes Assigned');
}

// 7. Action Required: Multiple reasons simultaneously
{
    const pr = new PRItem(makePR({
        mergeable: 'CONFLICTING',
        reviewDecision: 'CHANGES_REQUESTED',
        reviewThreads: { nodes: [{ isResolved: false }] },
    }), viewerLogin);
    assertEqual(pr.category, CATEGORIES.ACTION_REQUIRED, 'Multi-reason categorized as ACTION_REQUIRED');
    assert(pr.reasons.includes('Changes Requested'), 'Multi-reason contains Changes Requested');
    assert(pr.reasons.includes('Conflicts'), 'Multi-reason contains Conflicts');
    assert(pr.reasons.includes('Unresolved Comments'), 'Multi-reason contains Unresolved Comments');
}

// 8. Ready to Merge: Approved, green CI, no conflicts
{
    const pr = new PRItem(makePR({
        reviewDecision: 'APPROVED',
        mergeable: 'MERGEABLE',
    }), viewerLogin);
    assertEqual(pr.category, CATEGORIES.READY_TO_MERGE, 'Approved PR categorized as READY_TO_MERGE');
    assertEqual(pr.reasons, ['Approved'], 'Ready to merge reason is Approved');
}

// 9. Waiting on Review
{
    const pr = new PRItem(makePR({
        reviewDecision: 'REVIEW_REQUIRED',
    }), viewerLogin);
    assertEqual(pr.category, CATEGORIES.WAITING_REVIEW, 'Pending review categorized as WAITING_REVIEW');
    assertEqual(pr.reasons, ['Awaiting Review'], 'Reason is Awaiting Review');
}

// 10. Needs My Review: Direct review request from another author
{
    const pr = new PRItem(makePR({
        author: { login: 'bob' },
        reviewRequests: {
            nodes: [{ requestedReviewer: { login: 'alice' } }],
        },
    }), viewerLogin);
    assertEqual(pr.category, CATEGORIES.NEEDS_MY_REVIEW, 'Direct review request categorized as NEEDS_MY_REVIEW');
    assertEqual(pr.reasons, ['Review Requested'], 'Reason is Review Requested');
}

// 11. Previously reviewed by me without re-request: Excluded
{
    const pr = new PRItem(makePR({
        author: { login: 'bob' },
        latestReviews: {
            nodes: [{ author: { login: 'alice' }, state: 'COMMENTED' }],
        },
    }), viewerLogin);
    assertEqual(pr.category, null, 'Previously reviewed PR without re-request is excluded');
    assertEqual(pr.reasons, [], 'No reasons for excluded PR');
}

// 12. Needs My Review: Direct re-request on previously reviewed PR
{
    const pr = new PRItem(makePR({
        author: { login: 'bob' },
        reviewRequests: {
            nodes: [{ requestedReviewer: { login: 'alice' } }],
        },
        latestReviews: {
            nodes: [{ author: { login: 'alice' }, state: 'COMMENTED' }],
        },
    }), viewerLogin);
    assertEqual(pr.category, CATEGORIES.NEEDS_MY_REVIEW, 'Direct re-request categorized as NEEDS_MY_REVIEW');
    assertEqual(pr.reasons, ['Awaiting Re-review'], 'Reason is Awaiting Re-review');
}

// 13. Needs My Review: Team review request excluded by default
{
    const pr = new PRItem(makePR({
        author: { login: 'bob' },
        reviewRequests: {
            nodes: [{ requestedReviewer: { __typename: 'Team' } }],
        },
    }), viewerLogin, { includeTeamReviews: false });
    assertEqual(pr.category, null, 'Team review excluded when includeTeamReviews is false');
}

// 14. Needs My Review: Team review request included when enabled
{
    const pr = new PRItem(makePR({
        author: { login: 'bob' },
        reviewRequests: {
            nodes: [{ requestedReviewer: { __typename: 'Team' } }],
        },
    }), viewerLogin, { includeTeamReviews: true });
    assertEqual(pr.category, CATEGORIES.NEEDS_MY_REVIEW, 'Team review included when includeTeamReviews is true');
    assertEqual(pr.reasons, ['Team Review'], 'Reason is Team Review');
}

// 15. Team review request ignored if already reviewed by viewer
{
    const pr = new PRItem(makePR({
        author: { login: 'bob' },
        reviewRequests: {
            nodes: [{ requestedReviewer: { __typename: 'Team' } }],
        },
        latestReviews: {
            nodes: [{ author: { login: 'alice' }, state: 'APPROVED' }],
        },
    }), viewerLogin, { includeTeamReviews: true });
    assertEqual(pr.category, null, 'Team review excluded if already reviewed by viewer');
    assertEqual(pr.reasons, [], 'No reasons for excluded PR');
}

// 16. Assigned PR without review request with failing CI -> ACTION_REQUIRED (treated as owned)
{
    const pr = new PRItem(withChecks({
        author: { login: 'bob' },
        assignees: {
            nodes: [{ login: 'alice' }],
        },
        rollupState: 'FAILURE',
        contexts: [checkRun('test', 'FAILURE')],
        required: ['test'],
    }), viewerLogin);
    assertEqual(pr.category, CATEGORIES.ACTION_REQUIRED, 'Assigned PR without review request and failing CI is ACTION_REQUIRED');
    assertEqual(pr.reasons, ['CI Failed', 'Assigned'], 'Reasons include CI Failed and Assigned');
}

// 17. Assigned PR without review request and approved + passing CI -> READY_TO_MERGE (treated as owned)
{
    const pr = new PRItem(makePR({
        author: { login: 'bob' },
        assignees: {
            nodes: [{ login: 'alice' }],
        },
        reviewDecision: 'APPROVED',
        mergeable: 'MERGEABLE',
        statusCheckRollup: {
            state: 'SUCCESS',
            contexts: { nodes: [] },
        },
    }), viewerLogin);
    assertEqual(pr.category, CATEGORIES.READY_TO_MERGE, 'Assigned PR without review request and approved is READY_TO_MERGE');
    assertEqual(pr.reasons, ['Approved', 'Assigned'], 'Reasons include Approved and Assigned');
}

// 18. Assigned PR without review request awaiting review -> WAITING_REVIEW (treated as owned)
{
    const pr = new PRItem(makePR({
        author: { login: 'bob' },
        assignees: {
            nodes: [{ login: 'alice' }],
        },
    }), viewerLogin);
    assertEqual(pr.category, CATEGORIES.WAITING_REVIEW, 'Assigned PR without review request is WAITING_REVIEW');
    assertEqual(pr.reasons, ['Awaiting Review', 'Assigned'], 'Reasons include Awaiting Review and Assigned');
}

// 19. Assigned PR without review request in draft -> DRAFT (treated as owned)
{
    const pr = new PRItem(makePR({
        author: { login: 'bob' },
        isDraft: true,
        assignees: {
            nodes: [{ login: 'alice' }],
        },
    }), viewerLogin);
    assertEqual(pr.category, CATEGORIES.DRAFT, 'Assigned PR without review request in draft is DRAFT');
    assertEqual(pr.reasons, ['Draft', 'Assigned'], 'Reasons include Draft and Assigned');
}

// 20. Assigned PR with review request is still treated as owned (user is not a reviewer)
{
    const pr = new PRItem(makePR({
        author: { login: 'bob' },
        assignees: {
            nodes: [{ login: 'alice' }],
        },
        reviewRequests: {
            nodes: [{ requestedReviewer: { login: 'alice' } }],
        },
    }), viewerLogin);
    assertEqual(pr.category, CATEGORIES.WAITING_REVIEW, 'Assigned PR with review request is treated as owned (WAITING_REVIEW)');
    assertEqual(pr.reasons, ['Awaiting Review', 'Assigned'], 'Reasons include Awaiting Review and Assigned');
}

// 21. Assigned PR with review request and failing CI is ACTION_REQUIRED
{
    const pr = new PRItem(withChecks({
        author: { login: 'bob' },
        assignees: {
            nodes: [{ login: 'alice' }],
        },
        reviewRequests: {
            nodes: [{ requestedReviewer: { login: 'alice' } }],
        },
        rollupState: 'FAILURE',
        contexts: [checkRun('test', 'FAILURE')],
        required: ['test'],
    }), viewerLogin);
    assertEqual(pr.category, CATEGORIES.ACTION_REQUIRED, 'Assigned PR with review request and failing CI is ACTION_REQUIRED');
    assertEqual(pr.reasons, ['CI Failed', 'Assigned'], 'Reasons include CI Failed and Assigned');
}

// 21b. Assigned PR approved with pending checks is PENDING_CHECKS
{
    const pr = new PRItem(withChecks({
        author: { login: 'bob' },
        assignees: {
            nodes: [{ login: 'alice' }],
        },
        reviewDecision: 'APPROVED',
        rollupState: 'PENDING',
        contexts: [checkRun('test', null, 'IN_PROGRESS')],
        required: ['test'],
    }), viewerLogin);
    assertEqual(pr.category, CATEGORIES.PENDING_CHECKS, 'Assigned PR approved with pending checks is PENDING_CHECKS');
    assertEqual(pr.reasons, ['Pending Checks', 'Approved', 'Assigned'], 'Reasons include Pending Checks, Approved and Assigned');
}

// 22. Assigned PR without review request excluded when includeAssignedPRs: false
{
    const pr = new PRItem(makePR({
        author: { login: 'bob' },
        assignees: {
            nodes: [{ login: 'alice' }],
        },
    }), viewerLogin, { includeAssignedPRs: false });
    assertEqual(pr.category, null, 'Assigned PR excluded when includeAssignedPRs is false');
    assertEqual(pr.reasons, [], 'No reasons for excluded assigned PR');
}

// 23. Assigned PR with review request falls back to reviewer role when includeAssignedPRs: false
{
    const pr = new PRItem(makePR({
        author: { login: 'bob' },
        assignees: {
            nodes: [{ login: 'alice' }],
        },
        reviewRequests: {
            nodes: [{ requestedReviewer: { login: 'alice' } }],
        },
    }), viewerLogin, { includeAssignedPRs: false });
    assertEqual(pr.category, CATEGORIES.NEEDS_MY_REVIEW, 'Falls back to NEEDS_MY_REVIEW when includeAssignedPRs is false');
    assertEqual(pr.reasons, ['Review Requested'], 'Reason is Review Requested without Assigned tag');
}

// 24. Authored PR assigned to viewer remains categorized under authored rules even when includeAssignedPRs: false
{
    const pr = new PRItem(makePR({
        author: { login: 'alice' },
        assignees: {
            nodes: [{ login: 'alice' }],
        },
    }), viewerLogin, { includeAssignedPRs: false });
    assertEqual(pr.category, CATEGORIES.WAITING_REVIEW, 'Authored PR remains WAITING_REVIEW even when includeAssignedPRs is false');
    assertEqual(pr.reasons, ['Awaiting Review'], 'Authored PR does not have Assigned reason pill');
}

console.log('\n--- Testing RepoFilter ---');

// 12. Include filter
{
    const filter = new RepoFilter({ includeStr: 'canonical/*, ubuntu/kernel' });
    const pr1 = new PRItem(makePR({ repository: { nameWithOwner: 'canonical/multipass' } }), viewerLogin);
    const pr2 = new PRItem(makePR({ repository: { nameWithOwner: 'ubuntu/kernel' } }), viewerLogin);
    const pr3 = new PRItem(makePR({ repository: { nameWithOwner: 'random/other' } }), viewerLogin);
    assert(filter.matches(pr1), 'Include wildcard matched canonical/multipass');
    assert(filter.matches(pr2), 'Include exact matched ubuntu/kernel');
    assert(!filter.matches(pr3), 'Include rejected random/other');
}

// 13. Exclude filter
{
    const filter = new RepoFilter({ excludeStr: 'canonical/docs, noisy/*' });
    const pr1 = new PRItem(makePR({ repository: { nameWithOwner: 'canonical/docs' } }), viewerLogin);
    const pr2 = new PRItem(makePR({ repository: { nameWithOwner: 'noisy/bot-repo' } }), viewerLogin);
    const pr3 = new PRItem(makePR({ repository: { nameWithOwner: 'canonical/multipass' } }), viewerLogin);
    assert(!filter.matches(pr1), 'Exclude rejected canonical/docs');
    assert(!filter.matches(pr2), 'Exclude wildcard rejected noisy/bot-repo');
    assert(filter.matches(pr3), 'Allowed canonical/multipass');
}

// 14. Ignore archived and fork
{
    const filter = new RepoFilter({ ignoreArchived: true, ignoreForks: true });
    const prArchived = new PRItem(makePR({ repository: { nameWithOwner: 'canonical/old', isArchived: true } }), viewerLogin);
    const prFork = new PRItem(makePR({ repository: { nameWithOwner: 'canonical/forked', isFork: true } }), viewerLogin);
    const prNormal = new PRItem(makePR({ repository: { nameWithOwner: 'canonical/active' } }), viewerLogin);
    assert(!filter.matches(prArchived), 'Filtered out archived repo');
    assert(!filter.matches(prFork), 'Filtered out forked repo');
    assert(filter.matches(prNormal), 'Allowed active normal repo');
}

console.log('\n--- Testing Category Metadata & Default Expansion ---');
{
    for (const [key, meta] of Object.entries(CATEGORY_METADATA)) {
        if (key === CATEGORIES.DISMISSED || key === CATEGORIES.SNOOZED) {
            assertEqual(meta.defaultExpanded, false, `${key} (${meta.title}) section should not be expanded by default`);
        } else {
            assertEqual(meta.defaultExpanded, true, `${key} (${meta.title}) section should be expanded by default`);
        }
    }
}

console.log(`\nTests finished: ${passed} passed, ${failed} failed.`);
if (failed > 0) {
    throw new Error(`${failed} test(s) failed`);
}
