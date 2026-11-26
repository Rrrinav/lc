#pragma once

#include "ast.hpp"
#include "printer.hpp"

#include <memory>
#include <optional>
#include <ostream>
#include <set>
#include <string>
#include <utility>
#include <variant>
#include <vector>

namespace lc::cek {

struct Env;
using Env_ptr = std::shared_ptr<const Env>;

// A delayed argument. Its expression is interpreted in its saved environment
// only if evaluation later looks up the parameter that refers to it.
struct Thunk {
    ast::Node_id term;
    Env_ptr saved_environment;
};

// One environment entry. Environments form an immutable linked chain:
// each new binding points to the environment it extends.
struct Env {
    std::string name;
    Thunk binding;
    Env_ptr parent;
};

// A lambda plus the lexical environment that was active when it was created.
struct Closure {
    std::string parameter;
    ast::Node_id body;
    Env_ptr saved_environment;
};

// Add one binding in front of an existing environment. A later lookup finds
// this entry first, which gives ordinary lexical shadowing behavior.
inline auto extend_env(Env_ptr parent, std::string name, Thunk binding)
{
    return std::make_shared<const Env>(Env{std::move(name), std::move(binding), std::move(parent)});
}

// Find the nearest binding for `name`, if one exists.
inline auto lookup_environment(Env_ptr current, const std::string &name) -> std::optional<Thunk>
{

    while (current) {
        if (current->name == name) {
            return current->binding;
        }
        current = current->parent;
    }

    return std::nullopt;
}


// A neutral term has a variable at its head, so beta reduction cannot reduce
// the whole term. Its arguments remain delayed until readback normalizes them.
struct neutral;
using Neutral_ptr = std::shared_ptr<const neutral>;

struct Neutral_variable
{
    std::string name;
};

struct Neutral_application
{
    Neutral_ptr function;
    Thunk argument;
};

struct neutral
{
    std::variant<Neutral_variable, Neutral_application> data;
};

using Value = std::variant<Closure, Neutral_ptr>;

namespace detail {

// A CEK continuation frame for an application. Call-by-name never evaluates
// the argument before applying a closure; it stores the argument as a thunk in
// the closure's environment instead.
struct Apply_frame
{
    ast::Node_id argument;
    Env_ptr environment;
};

inline auto make_neutral_variable(std::string name) -> Neutral_ptr
{
    return std::make_shared<const neutral>(neutral{Neutral_variable{std::move(name)}});
}

inline auto make_neutral_application(Neutral_ptr function, Thunk argument) -> Neutral_ptr
{
    return std::make_shared<const neutral>(neutral{Neutral_application{std::move(function), std::move(argument)}});
}

// Collect names that can be free in a runtime environment. This is used only
// for choosing a readable binder during readback; it does not affect runtime
// evaluation.
inline auto collect_free_names(const ast::Ast_context &ctx,
                              ast::Node_id node,
                              std::set<std::string> &names,
                              std::set<std::string> bound = {}) -> void
{
    auto data = ctx.get(node);
    std::visit(
        [&](const auto &value) {
            using T = std::decay_t<decltype(value)>;
            if constexpr (std::is_same_v<T, ast::Var>) {
                if (!bound.contains(value.name)) {
                    names.insert(value.name);
                }
            } else if constexpr (std::is_same_v<T, ast::Abs>) {
                auto next = bound;
                next.insert(value.param);
                collect_free_names(ctx, value.body, names, std::move(next));
            } else if constexpr (std::is_same_v<T, ast::App>) {
                collect_free_names(ctx, value.left, names, bound);
                collect_free_names(ctx, value.right, names, std::move(bound));
            }
        },
        data);
}

inline auto collect_environment_names(const ast::Ast_context &ctx,
                                      Env_ptr environment,
                                      std::set<std::string> &names) -> void
{
    for (auto current = std::move(environment); current; current = current->parent) {
        names.insert(current->name);
        collect_free_names(ctx, current->binding.term, names);
    }
}

class Machine
{
public:
    explicit Machine(ast::Ast_context &ctx) : _ctx(ctx) {}

    auto evaluate(ast::Node_id term) const -> ast::Node_id
    {
        return readback(run(term, nullptr), {});
    }

private:
    ast::Ast_context &_ctx;

    // The actual CEK loop. `control` and `environment` are the C and E
    // registers; `continuation` is K. Variables jump to their thunk, lambdas
    // become closures, and applications push one frame while evaluating the
    // function position.
    auto run(ast::Node_id term, Env_ptr environment) const -> Value
    {
        ast::Node_id control = term;
        Env_ptr current_environment = std::move(environment);
        std::vector<Apply_frame> continuation;

        while (true) {
            auto node = _ctx.get(control);
            std::optional<Value> result;

            std::visit(
                [&](const auto &value) {
                    using T = std::decay_t<decltype(value)>;

                    if constexpr (std::is_same_v<T, ast::Var>) {
                        if (auto binding = lookup_environment(current_environment, value.name)) {
                            control = binding->term;
                            current_environment = binding->saved_environment;
                        } else {
                            result = make_neutral_variable(value.name);
                        }
                    } else if constexpr (std::is_same_v<T, ast::Abs>) {
                        result = Closure{value.param, value.body, current_environment};
                    } else if constexpr (std::is_same_v<T, ast::App>) {
                        auto left = value.left;
                        auto right = value.right;
                        auto left_data = _ctx.get(left);

                        // `print` is a primitive rather than an ordinary
                        // lambda. Its argument is normalized before the side
                        // effect, matching the substitution-based evaluators.
                        if (auto *variable = std::get_if<ast::Var>(&left_data);
                            variable && variable->name == "print") {
                            auto printed_value = run(right, current_environment);
                            auto printed_term = readback(printed_value, {});
                            ast::Printer{_ctx, std::cout}(printed_term);
                            std::cout << '\n';
                            result = std::move(printed_value);
                        } else {
                            continuation.push_back(Apply_frame{right, current_environment});
                            control = left;
                        }
                    } else {
                        result = make_neutral_variable("<\\0>");
                    }
                },
                node);

            if (!result.has_value()) {
                continue;
            }

            if (continuation.empty()) {
                return std::move(*result);
            }

            auto frame = std::move(continuation.back());
            continuation.pop_back();

            if (auto *closure = std::get_if<Closure>(&*result)) {
                control = closure->body;
                current_environment = extend_env(
                    closure->saved_environment,
                    closure->parameter,
                    Thunk{frame.argument, frame.environment});
                continue;
            }

            auto neutral_function = std::get<Neutral_ptr>(*result);
            result = make_neutral_application(
                std::move(neutral_function),
                Thunk{frame.argument, frame.environment});
            if (continuation.empty()) {
                return std::move(*result);
            }
        }
    }

    auto fresh_parameter(const std::string &base,
                         const std::set<std::string> &forbidden) const -> std::string
    {
        if (!forbidden.contains(base)) {
            return base;
        }

        for (std::size_t suffix = 1;; ++suffix) {
            auto candidate = base + std::string(suffix, '\'');
            if (!forbidden.contains(candidate)) {
                return candidate;
            }
        }
    }

    auto readback(const Value &value, std::set<std::string> forbidden) const -> ast::Node_id
    {
        if (auto *closure = std::get_if<Closure>(&value)) {
            std::set<std::string> environment_names;
            std::set<std::string> needed_bindings;
            collect_free_names(_ctx, closure->body, needed_bindings, {closure->parameter});
            for (auto current = closure->saved_environment; current; current = current->parent) {
                if (needed_bindings.contains(current->name)) {
                    collect_free_names(_ctx, current->binding.term, environment_names);
                }
            }
            forbidden.insert(environment_names.begin(), environment_names.end());

            auto parameter = fresh_parameter(closure->parameter, forbidden);
            auto neutral_variable = _ctx.make_var(parameter);
            auto body_environment = extend_env(
                closure->saved_environment,
                closure->parameter,
                Thunk{neutral_variable, nullptr});

            auto body_value = run(closure->body, body_environment);
            forbidden.insert(parameter);
            return _ctx.make_abs(parameter, readback(body_value, std::move(forbidden)));
        }

        auto neutral_value = std::get<Neutral_ptr>(value);
        return readback_neutral(*neutral_value, std::move(forbidden));
    }

    auto readback_neutral(const neutral &value, std::set<std::string> forbidden) const -> ast::Node_id
    {
        return std::visit(
            [&](const auto &neutral_value) -> ast::Node_id {
                using T = std::decay_t<decltype(neutral_value)>;
                if constexpr (std::is_same_v<T, Neutral_variable>) {
                    return _ctx.make_var(neutral_value.name);
                } else {
                    auto function = readback_neutral(*neutral_value.function, forbidden);
                    auto argument_value = run(neutral_value.argument.term, neutral_value.argument.saved_environment);
                    auto argument = readback(argument_value, std::move(forbidden));
                    return _ctx.make_app(function, argument);
                }
            },
            value.data);
    }
};

} // namespace detail

// Strategy used by `Evaluator<cek_machine>`.
struct cek_machine
{
    auto evaluate(ast::Ast_context &ctx, ast::Node_id ast) const -> ast::Node_id
    {
        return detail::Machine{ctx}.evaluate(ast);
    }
};

} // namespace lc::cek

namespace lc {
using cek_machine = cek::cek_machine;
}
