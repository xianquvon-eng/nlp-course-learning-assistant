#include "llama.h"

#include <algorithm>
#include <array>
#include <charconv>
#include <cstdio>
#include <filesystem>
#include <fstream>
#include <iostream>
#include <memory>
#include <stdexcept>
#include <string>
#include <string_view>
#include <vector>

#ifdef _WIN32
#include <fcntl.h>
#include <io.h>
using NativeChar = wchar_t;
#else
using NativeChar = char;
#endif

namespace {
constexpr int contextTokens = 4096;
constexpr int batchTokens = 512;
constexpr size_t promptBytes = 64 * 1024;
constexpr size_t outputBytes = 32 * 1024;

struct Arguments {
    std::string model;
    std::string grammar;
    std::string backend;
    int threads = 0;
    int maxTokens = 0;
};

int argumentNumber(std::string_view value, int max) {
    int number = 0;
    const auto parsed = std::from_chars(value.data(), value.data() + value.size(), number);
    if (parsed.ec != std::errc() || parsed.ptr != value.data() + value.size() ||
        number < 1 || number > max) {
        throw std::runtime_error("Invalid numeric argument.");
    }
    return number;
}

Arguments parseArguments(int argc, NativeChar **argv) {
    if (argc != 11) {
        throw std::runtime_error("Expected --model, --grammar, --backend, --threads and --max-tokens.");
    }

    Arguments result;
    for (int i = 1; i < argc; i += 2) {
        const auto name = std::filesystem::path(argv[i]).u8string();
        const auto value = std::filesystem::path(argv[i + 1]).u8string();
        if (name == "--model") {
            result.model = value;
        } else if (name == "--grammar") {
            result.grammar = value;
        } else if (name == "--backend") {
            result.backend = value;
        } else if (name == "--threads") {
            result.threads = argumentNumber(value, 16);
        } else if (name == "--max-tokens") {
            result.maxTokens = argumentNumber(value, 1024);
        } else {
            throw std::runtime_error("Unexpected argument.");
        }
    }
    if (result.model.empty() || result.grammar.empty() || result.threads == 0 ||
        result.maxTokens == 0 || (result.backend != "metal" && result.backend != "cpu")) {
        throw std::runtime_error("Missing or invalid argument.");
    }
    return result;
}

std::string readBounded(std::istream &input, size_t limit) {
    std::string contents(limit + 1, '\0');
    input.read(contents.data(), static_cast<std::streamsize>(contents.size()));
    const auto count = static_cast<size_t>(input.gcount());
    if (count == 0 || count > limit || input.bad()) {
        throw std::runtime_error("Input is unreadable, empty or too large.");
    }
    contents.resize(count);
    return contents;
}

class Backend {
public:
    Backend() {
        llama_log_set([](ggml_log_level level, const char *line, void *) {
            if (level == GGML_LOG_LEVEL_ERROR) {
                std::fputs(line, stderr);
            }
        }, nullptr);
        llama_backend_init();
    }

    ~Backend() { llama_backend_free(); }

    Backend(const Backend &) = delete;
    Backend &operator=(const Backend &) = delete;
};

std::vector<llama_token> tokenize(const llama_vocab *vocab, const std::string &prompt, int maxTokens) {
    // Swift supplies the Qwen3.5 chat template, including its special markers.
    // The tokenizer must parse those markers without inserting another BOS.
    const int capacity = contextTokens - maxTokens;
    std::vector<llama_token> tokens(capacity);
    const int count = llama_tokenize(vocab, prompt.data(), static_cast<int>(prompt.size()),
                                     tokens.data(), capacity, false, true);
    if (count <= 0) {
        throw std::runtime_error("Prompt exceeds the model context or cannot be tokenized.");
    }
    tokens.resize(count);
    return tokens;
}

void decode(llama_context *context, llama_batch_ext *batch, const llama_token *tokens,
            int count, llama_pos start, bool output) {
    llama_batch_ext_clear(batch);
    for (int i = 0; i < count; ++i) {
        const auto index = llama_batch_ext_add_token(batch, 0, tokens[i]);
        const llama_pos position = start + i;
        if (index < 0 || !llama_batch_ext_set_pos(batch, index, &position)) {
            throw std::runtime_error("Cannot prepare model input.");
        }
    }
    if (output && !llama_batch_ext_set_output_logits(batch, count - 1, true)) {
        throw std::runtime_error("Cannot request model output.");
    }
    if (llama_process(context, LLAMA_PROCESS_TYPE_DECODE, batch) != 0) {
        throw std::runtime_error("Model inference could not complete.");
    }
}

std::string generate(const Arguments &args, const std::string &prompt, const std::string &grammar) {
    Backend backend;
    const bool useMetal = args.backend == "metal";
    auto modelParams = llama_model_default_params();
    std::array<ggml_backend_dev_t, 2> devices{};
    if (useMetal) {
        const auto metal = ggml_backend_reg_by_name("MTL");
        if (!metal || ggml_backend_reg_dev_count(metal) == 0) {
            throw std::runtime_error("Metal is unavailable.");
        }
        devices[0] = ggml_backend_reg_dev_get(metal, 0);
    }
    modelParams.devices = devices.data();
    modelParams.n_gpu_layers = useMetal ? -1 : 0;
    // Override the default model loading progress dots on stderr.
    modelParams.progress_callback = [](float, void *) { return true; };
    const std::unique_ptr<llama_model, decltype(&llama_model_free)> model(
        llama_model_load_from_file(args.model.c_str(), modelParams), llama_model_free);
    if (!model) {
        throw std::runtime_error("Cannot load bundled model weights.");
    }

    const auto vocab = llama_model_get_vocab(model.get());
    const auto tokens = tokenize(vocab, prompt, args.maxTokens);
    auto contextParams = llama_context_default_params();
    contextParams.n_ctx = contextTokens;
    contextParams.n_batch = batchTokens;
    contextParams.n_ubatch = batchTokens;
    contextParams.n_threads = args.threads;
    contextParams.n_threads_batch = args.threads;
    contextParams.offload_kqv = useMetal;
    contextParams.op_offload = useMetal;
    const std::unique_ptr<llama_context, decltype(&llama_free)> context(
        llama_init_from_model(model.get(), contextParams), llama_free);
    if (!context) {
        throw std::runtime_error("Cannot create the model context.");
    }

    const std::unique_ptr<llama_sampler, decltype(&llama_sampler_free)> sampler(
        llama_sampler_chain_init(llama_sampler_chain_default_params()), llama_sampler_free);
    auto *grammarSampler = llama_sampler_init_grammar(vocab, grammar.c_str(), "root");
    if (!grammarSampler) {
        throw std::runtime_error("Cannot load the output grammar.");
    }
    llama_sampler_chain_add(sampler.get(), grammarSampler);
    llama_sampler_chain_add(sampler.get(), llama_sampler_init_greedy());

    const std::unique_ptr<llama_batch_ext, decltype(&llama_batch_ext_free)> batch(
        llama_batch_ext_init(context.get()), llama_batch_ext_free);
    if (!batch) {
        throw std::runtime_error("Cannot allocate the model batch.");
    }
    const int inputCount = static_cast<int>(tokens.size());
    for (int position = 0; position < inputCount; position += batchTokens) {
        const int count = std::min(batchTokens, inputCount - position);
        decode(context.get(), batch.get(), tokens.data() + position, count, position,
               position + count == inputCount);
    }

    std::string output;
    // Reserve one extra sampling step so exactly maxTokens content tokens can still end cleanly.
    for (int step = 0; step <= args.maxTokens; ++step) {
        const auto token = llama_sampler_sample(sampler.get(), context.get(), -1);
        if (llama_vocab_is_eog(vocab, token)) {
            return output;
        }
        if (step == args.maxTokens) {
            break;
        }
        std::array<char, 512> piece;
        const int count = llama_token_to_piece(vocab, token, piece.data(), static_cast<int>(piece.size()), 0, false);
        if (count <= 0 || output.size() + static_cast<size_t>(count) > outputBytes) {
            throw std::runtime_error("Invalid or excessive model output.");
        }
        output.append(piece.data(), count);
        decode(context.get(), batch.get(), &token, 1, inputCount + step, true);
    }
    throw std::runtime_error("Model response did not finish within its token limit.");
}
}  // namespace

#ifdef _WIN32
int wmain(int argc, wchar_t **argv) {
#else
int main(int argc, char **argv) {
#endif
    try {
#ifdef _WIN32
        if (_setmode(_fileno(stdin), _O_BINARY) == -1 || _setmode(_fileno(stdout), _O_BINARY) == -1) {
            throw std::runtime_error("Cannot configure the inference pipes.");
        }
#endif
        const auto args = parseArguments(argc, argv);
        std::ifstream grammarInput(std::filesystem::u8path(args.grammar), std::ios::binary);
        const auto grammar = readBounded(grammarInput, 16 * 1024);
        const auto prompt = readBounded(std::cin, promptBytes);
        const auto output = generate(args, prompt, grammar);
        std::cout << output << '\n';
        return std::cout ? 0 : 1;
    } catch (const std::exception &error) {
        std::fprintf(stderr, "NLPproInference: %s\n", error.what());
        return 1;
    }
}
