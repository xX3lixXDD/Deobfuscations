"""Exercise convergence and bounded-walk correctness on synthetic CFGs."""
import sys
import unittest
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parent / 'archive147' / 'engine'))
from obfuscators.luraph_v15 import devirt as D
from luasym import Unsupported
import structure


class State:
    def __init__(self, pc):
        self.mode, self.pc, self.locs = 0, pc, ()
    def key(self, _link):
        return (0, self.pc, 0, (), (), ())


def context(walk_only):
    prog = D.Program.__new__(D.Program)
    prog.walk_seconds = None
    lifter = SimpleNamespace(walk_only=walk_only, stack_base=None, jump_regs=set(),
                             pack_killed=set(), pack_unstable=set())
    vm = SimpleNamespace(kstack_link=None, info={'external_vm':True})
    return prog, lifter, vm


class WalkerTests(unittest.TestCase):
    def test_recovered_node_does_not_count_as_a_current_error(self):
        prog, lf, vm = context(True)
        states = {i: State(i) for i in range(5)}
        calls = []
        class Stepper:
            def initial(self): return states[0]
            def step(self, state, _):
                calls.append(state.pc)
                if state.pc == 1 and calls.count(1) == 1:
                    raise Unsupported('initial unresolved constant')
                if state.pc == 3:
                    raise Unsupported('another unresolved constant')
                return D.Node([])
        def propagate(node, facts, succ, lifter):
            pc = calls[-1]
            if pc==0:
                succ.extend([(states[2], {}), (states[1], {'a':('c',1)})])
            elif pc==2:
                succ.extend([(states[4], {}), (states[1], {'a':('c',2)})])
            elif pc==1 and not getattr(node, 'error', None):
                succ.append((states[3], {}))
            return None
        with patch.object(D, 'propagate', side_effect=propagate), \
             patch.object(D, 'meet', side_effect=lambda _old,new:new), \
             patch.object(D, 'WALK_MAX_ERRORS', 1):
            _, order, restart = prog._walk(vm, lf, Stepper(), 100)
        self.assertFalse(restart)
        self.assertIn(4, calls, 'later useful work must not be stopped by a resolved old error')
        self.assertEqual(calls.count(1), 2)
        by_pc = {key[1]:node for key,node in order}
        self.assertFalse(getattr(by_pc[1], 'error', None))
        self.assertTrue(getattr(by_pc[3], 'error', None))

    def test_respecialization_that_fails_counts_toward_error_limit(self):
        prog, lf, vm = context(True)
        states = {i: State(i) for i in range(5)}
        calls = []
        class Stepper:
            def initial(self): return states[0]
            def step(self, state, _):
                calls.append(state.pc)
                if state.pc == 1 and calls.count(1) == 2:
                    raise Unsupported('newly unspecialized state')
                if state.pc == 3:
                    raise Unsupported('another unresolved constant')
                return D.Node([])
        def propagate(node, facts, succ, lifter):
            pc = calls[-1]
            if pc==0:
                succ.extend([(states[2], {}), (states[1], {'a':('c',1)})])
            elif pc==2:
                succ.extend([(states[4], {}), (states[3], {}), (states[1], {'a':('c',2)})])
            return None
        with patch.object(D, 'propagate', side_effect=propagate), \
             patch.object(D, 'meet', side_effect=lambda _old,new:new), \
             patch.object(D, 'WALK_MAX_ERRORS', 1):
            _, order, restart = prog._walk(vm, lf, Stepper(), 100)
        self.assertFalse(restart)
        self.assertNotIn(4, calls)
        self.assertTrue(lf.walk_incomplete)
        self.assertEqual(sum(bool(getattr(node,'error',None)) for _,node in order), 2)

    def test_respecialization_discovers_carried_local_and_restarts(self):
        prog, lf, vm = context(False)
        states = {i: State(i) for i in range(3)}
        calls = []
        class Stepper:
            new_carry = False
            def initial(self): return states[0]
            def step(self, state, _):
                calls.append(state.pc)
                if state.pc == 1 and calls.count(1) == 2:
                    self.new_carry = True
                return D.Node([])
        def propagate(node, facts, succ, lifter):
            pc = calls[-1]
            if pc == 0:
                succ.extend([(states[2], {}), (states[1], {'a': ('c', 1)})])
            elif pc == 2:
                succ.append((states[1], {'a': ('c', 2)}))
            return None
        stepper = Stepper()
        with patch.object(D, 'propagate', side_effect=propagate), \
             patch.object(D, 'meet', side_effect=lambda _old, new: new):
            _, _, restart = prog._walk(vm, lf, stepper, 100)
        self.assertTrue(restart)
        self.assertFalse(stepper.new_carry)
        self.assertEqual(calls.count(1), 2)
        self.assertEqual(lf.instruction_facts, {})

    def test_missing_successor_does_not_link_to_a_different_state_at_same_pc(self):
        # A VM may reach the same pc with different carried state. Matching by
        # pc alone would silently execute the wrong branch.
        class Variant:
            def __init__(self, pc, variant): self.pc, self.variant = pc, variant
            def key(self, _link): return (0, self.pc, self.variant, (), (), ())
        entry, other, missing = Variant(1, 0), Variant(524, 1), Variant(524, 2)
        order = [(entry.key(None), D.Node([], outcome=D.Next(missing))),
                 (other.key(None), D.Node([], outcome=D.Ret(D.Multi([]))))]
        start, blocks = structure.build_cfg(entry.key(None), order, D, None)
        self.assertEqual(blocks[start].kind, 'error')
        self.assertEqual(blocks[start].error, 'unexplored successor 0:524')

    def test_mutated_queued_state_is_not_stepped_under_its_old_key(self):
        prog, lf, vm = context(False)
        class MutableState:
            def __init__(self, pc): self.mode, self.pc, self.locs, self.version = 0, pc, (), 0
            def key(self, _link): return (0, self.pc, self.version, (), (), ())
        states = {i: MutableState(i) for i in range(3)}
        calls = []
        class Stepper:
            def initial(self): return states[0]
            def step(self, state, _):
                calls.append(state.pc)
                if state.pc == 2:
                    states[1].version = 1
                return D.Node([])
        def propagate(node, facts, succ, lifter):
            if calls[-1] == 0:
                succ.extend([(states[1], {}), (states[2], {})])
            return None
        with patch.object(D, 'propagate', side_effect=propagate):
            _, order, restart = prog._walk(vm, lf, Stepper(), 100)
        self.assertFalse(restart)
        self.assertTrue(lf.walk_incomplete)
        self.assertEqual(calls, [0, 2])
        nodes = {key[1]: node for key, node in order}
        self.assertEqual(nodes[1].error, 'VM state changed after it was queued')

    def test_state_mutated_by_stepping_does_not_propagate(self):
        prog, lf, vm = context(False)
        class MutableState:
            def __init__(self): self.mode, self.pc, self.locs, self.version = 0, 5, (), 0
            def key(self, _link): return (0, self.pc, self.version, (), (), ())
        state = MutableState()
        class Stepper:
            def initial(self): return state
            def step(self, state, _):
                state.version = 1
                return D.Node([], outcome=D.Ret(D.Multi([])))
        with patch.object(D, 'propagate') as propagate:
            _, order, restart = prog._walk(vm, lf, Stepper(), 100)
        self.assertFalse(restart)
        self.assertTrue(lf.walk_incomplete)
        self.assertEqual(order[0][1].error, 'VM state changed while stepping')
        propagate.assert_not_called()

    def test_timeout_marks_queued_successors_without_dropping_branches(self):
        prog, lf, vm = context(False)
        prog.walk_seconds = 1
        states = {i: State(i) for i in range(3)}
        class Stepper:
            def initial(self): return states[0]
            def step(self, state, _):
                if state.pc == 0:
                    return D.Node([], cond=D.Reg(1),
                                  then=D.Node([], outcome=D.Next(states[1])),
                                  els=D.Node([], outcome=D.Next(states[2])))
                return D.Node([], outcome=D.Ret(D.Multi([])))
        clock = iter([0, 0, 2])
        with patch.object(D.time, 'monotonic', side_effect=lambda: next(clock)):
            entry, order, restart = prog._walk(vm, lf, Stepper(), 100)
        self.assertFalse(restart)
        self.assertTrue(lf.walk_incomplete)
        self.assertEqual({key[1] for key, _ in order}, {0, 1, 2})
        start, blocks = structure.build_cfg(entry.key(None), order, D, None)
        self.assertEqual(blocks[start].kind, 'cond')
        self.assertEqual(sum(b.kind == 'error' for b in blocks.values()), 2)
        self.assertTrue(all('budget exhausted' in b.error for b in blocks.values() if b.kind == 'error'))

    def test_step_budget_marks_current_state_even_if_queue_is_empty(self):
        prog, lf, vm = context(False)
        vm.info = {'external_vm':False}
        state = State(1)
        class Stepper:
            def initial(self): return state
            def step(self, state, _): return D.Node([],outcome=D.Next(state))
        tick = [0]
        def propagate(node, facts, succ, lifter):
            tick[0] += 1
            succ.append((state, {'x':('c',tick[0])}))
            return None
        with patch.object(D,'propagate',side_effect=propagate), \
             patch.object(D,'meet',side_effect=lambda _old,new:new):
            entry, order, restart = prog._walk(vm,lf,Stepper(),2)
        self.assertFalse(restart)
        self.assertTrue(lf.walk_incomplete)
        self.assertEqual(len(order),1)
        self.assertIn('budget exhausted',order[0][1].error)
        _, blocks = structure.build_cfg(entry.key(None), order, D, None)
        self.assertEqual(next(iter(blocks.values())).kind,'error')

if __name__ == '__main__': unittest.main()
